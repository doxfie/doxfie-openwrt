'use strict';

import { popen, readfile, rename, stat, unlink, writefile } from 'fs';
import timezones from 'luci.zoneinfo';
import * as store from 'doxfie.store';

const config = 'passwall2';
const section = 'doxfie_updates';
const geo_rules = '@global_rules[0]';
const status_file = '/etc/doxfie-updates-status.json';
const default_time = '05:00';
const merge_retry = '/tmp/doxfie-updates-merge';
// A failed scheduled update is repeated once an hour, up to this many attempts a day.
const attempts = 4;
// Geo goes last: its restart runs in the background.
const actions = ['subscription_refresh', 'presets_sync', 'geo'];
const clock_pattern = /^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$/;
const system_section = '@system[0]';

function router_clock(ctx, offer_selection) {
	const zone = ctx.get('system', system_section, 'zonename') ?? '';
	const timezone = ctx.get('system', system_section, 'timezone') ?? '';
	const clock = localtime(time());
	const needs_selection = !zone || zone == 'UTC' || zone == 'Etc/UTC';
	return {
		zone, timezone,
		date: sprintf('%02d.%02d.%04d, %02d:%02d', clock.mday, clock.mon, clock.year, clock.hour, clock.min),
		zones: offer_selection && needs_selection ? sort(uniq(['UTC', ...keys(timezones)])) : []
	};
}

function apply_clock() {
	return system('umask 022; /etc/init.d/system reload >/dev/null 2>&1 && ' +
		'if pidof crond >/dev/null; then /etc/init.d/cron restart >/dev/null 2>&1; fi') == 0;
}

function check_clock(ctx, data) {
	const zone = data?.zone;
	const expected = data?.expected;
	if (type(zone) != 'string' || (zone != 'UTC' && index(keys(timezones), zone) < 0))
		return { state: 'invalid', message: 'Выбери часовой пояс из списка' };
	const timezone = zone == 'UTC' ? 'GMT0' : timezones[zone];
	const previous_zone = ctx.get('system', system_section, 'zonename');
	const previous_tz = ctx.get('system', system_section, 'timezone');
	if (length(ctx.changes('system') ?? {}) || (previous_zone ?? '') != expected?.zone ||
		(previous_tz ?? '') != expected?.timezone)
		return { state: 'conflict', message: 'Системные настройки роутера изменились или в LuCI есть несохраненные изменения. Проверь их и попробуй снова' };
	return { state: 'valid', timezone, previous_zone, previous_tz };
}

function save_clock(ctx, data) {
	const check = check_clock(ctx, data);
	if (check.state != 'valid')
		return check;
	const timezone = check.timezone;
	const previous_zone = check.previous_zone;
	const previous_tz = check.previous_tz;
	const zone = data.zone;
	if (previous_zone == zone && previous_tz == timezone)
		return { state: 'done' };
	if (!ctx.set('system', system_section, 'zonename', zone) ||
		!ctx.set('system', system_section, 'timezone', timezone) || !store.commit(ctx, 'system')) {
		ctx.revert('system');
		return { state: 'failed' };
	}
	if (apply_clock())
		return { state: 'done' };

	const restored = (previous_zone == null ? ctx.delete('system', system_section, 'zonename') :
		ctx.set('system', system_section, 'zonename', previous_zone)) &&
		(previous_tz == null ? ctx.delete('system', system_section, 'timezone') :
			ctx.set('system', system_section, 'timezone', previous_tz)) &&
		store.commit(ctx, 'system') && apply_clock();
	return { state: 'failed', message: restored ? 'Не удалось применить часовой пояс. Прежние настройки восстановлены' :
		'Не удалось применить часовой пояс. Проверь системные настройки роутера' };
}

function history() {
	try {
		const saved = json(readfile(status_file, 4096) ?? '{}');
		return type(saved) == 'object' ? saved : {};
	} catch {
		return {};
	}
}

function entries(ctx, subscription) {
	const options = ctx.get_all(config, section);
	const last = history();
	const items = {};
	for (let action in actions) {
		const geo = action == 'geo';
		const sub = action == 'subscription_refresh';
		const native_section = geo ? geo_rules : sub ? subscription.section : null;
		const native = !!(native_section && ctx.get(config, native_section, 'update_week_mode'));
		const native_time = (native_section && ctx.get(config, native_section, 'update_time_mode')) || '';
		const padded = length(native_time) == 4 ? '0' + native_time : native_time;
		const fallback = native && match(padded, clock_pattern) ? padded : default_time;
		const scheduled = options?.[action + '_time'] ?? fallback;
		// A fresh installation sets only geo. Keep the other defaults until first save.
		const configured = options?.[action + '_enabled'];
		const enabled = configured != null ? configured == '1' : geo ? native : subscription.managed;
		const outcome = last[action];
		const stamp = outcome?.at ? localtime(outcome.at) : null;
		items[action] = {
			enabled, scheduled, native,
			ready: !sub || subscription.managed,
			last: stamp ? {
				date: sprintf('%02d.%02d.%04d, %02d:%02d', stamp.mday, stamp.mon, stamp.year, stamp.hour, stamp.min),
				state: outcome.state, automatic: !!outcome.automatic
			} : null
		};
	}
	return items;
}

function day(clock) {
	return clock.year * 10000 + clock.mon * 100 + clock.mday;
}

function due(ctx, subscription, clock) {
	const current = sprintf('%02d:%02d', clock.hour, clock.min);
	const items = entries(ctx, subscription);
	const last = history();
	return filter(actions, action => {
		const item = items[action];
		const retry = last[action]?.retry;
		const elapsed = time() - +(retry?.at ?? 0);
		return item.enabled && item.ready && !item.native && item.scheduled <= current &&
			+(last[action]?.auto_day ?? 0) < day(clock) &&
			!(retry?.day == day(clock) && elapsed >= 0 && elapsed < 3600);
	});
}

function write_history(last) {
	return writefile(status_file + '.next', sprintf('%J\n', last)) &&
		rename(status_file + '.next', status_file);
}

function record(action, state, started, tick) {
	const last = history();
	const today = day(localtime(tick ?? started));
	const retry = last[action]?.retry?.day == today ? last[action].retry : null;
	const item = { at: started, state, automatic: tick != null, auto_day: last[action]?.auto_day ?? 0 };
	// A manual update after a failed scheduled one replaces it, but does not use up its attempts.
	if (tick != null || retry) {
		const tries = (retry?.tries ?? 0) + (tick != null ? 1 : 0);
		if (state == 'done' || tries >= attempts)
			item.auto_day = today;
		else
			item.retry = { day: today, tries, at: tick ?? retry.at };
	}
	last[action] = item;
	return write_history(last);
}

function save(ctx, items, subscription) {
	if (type(items) != 'object' || length(keys(items)) != length(actions) || length(filter(actions, action =>
		type(items[action]?.enabled) != 'bool' || type(items[action]?.scheduled) != 'string' ||
		!match(items[action].scheduled, clock_pattern))))
		return { state: 'invalid' };
	if (length(ctx.changes(config) ?? {}))
		return { state: 'conflict' };

	const old = ctx.get_all(config, section);
	const native_geo = ctx.get(config, geo_rules, 'update_week_mode');
	const sub = subscription.section;
	const native_sub = sub && ctx.get(config, sub, 'update_week_mode');
	if (native_sub && !match(sub, /^[a-zA-Z0-9_]+$/))
		return { state: 'invalid' };
	const crontab = native_geo || native_sub ? readfile('/etc/crontabs/root') : null;
	if ((old ? old['.type'] != 'doxfie_updates' : !ctx.set(config, section, 'doxfie_updates')) ||
		length(filter(actions, action => !ctx.set(config, section, action + '_enabled', items[action].enabled ? '1' : '0') ||
			!ctx.set(config, section, action + '_time', items[action].scheduled))) ||
		(native_sub && !ctx.delete(config, sub, 'update_week_mode')) ||
		(native_geo && !ctx.delete(config, geo_rules, 'update_week_mode')) ||
		((native_geo || native_sub) && system('/usr/libexec/doxfie-cron --clear-native ' +
			(native_geo ? 'yes' : 'no') + ' ' + (native_sub ? sub : '-')) != 0)) {
		ctx.revert(config);
		return { state: 'failed' };
	}
	if (!store.commit(ctx, config)) {
		ctx.revert(config);
		const restore = crontab != null && popen('crontab -', 'w');
		if (restore) {
			restore.write(crontab);
			restore.close();
		}
		return { state: 'failed' };
	}
	return { state: 'done' };
}

// The panel shows one schedule. Older versions and PassWall2 itself could leave several.
function split(ctx, subscription) {
	if (!subscription.managed || time() - (stat(merge_retry)?.mtime ?? 0) < 3600)
		return false;
	const items = values(entries(ctx, subscription));
	return length(filter(items, item => item.native || item.enabled != items[0].enabled ||
		item.scheduled != items[0].scheduled)) > 0;
}

// Keep the earliest active time for every source.
function merge(ctx, subscription, clock) {
	const items = entries(ctx, subscription);
	const active = filter(values(items), item => item.enabled);
	const times = sort(filter(map(length(active) ? active : values(items), item => item.scheduled),
		value => match(value, clock_pattern)));
	const item = { enabled: length(active) > 0, scheduled: times[0] ?? default_time };
	const waiting = due(ctx, subscription, clock);
	const result = save(ctx, { subscription_refresh: item, presets_sync: item, geo: item }, subscription);
	if (result.state != 'done') {
		writefile(merge_retry, '');
		return result;
	}
	unlink(merge_retry);
	// A source that was not due must not start in the middle of the day.
	const added = filter(due(ctx, subscription, clock), action => index(waiting, action) < 0);
	if (length(added)) {
		const last = history();
		for (let action in added)
			last[action] = { ...(last[action] ?? {}), auto_day: day(clock) };
		write_history(last);
	}
	return result;
}

export { actions, entries, due, split, merge, record, save, router_clock, check_clock, save_clock };
