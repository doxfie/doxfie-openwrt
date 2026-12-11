'use strict';

import { popen, readfile, rename, writefile } from 'fs';

const config = 'passwall2';
const section = 'doxfie_updates';
const geo_rules = '@global_rules[0]';
const status_file = '/etc/doxfie-updates-status.json';
const default_times = { subscription_refresh: '05:15', presets_sync: '05:30', geo: '05:00' };
const actions = keys(default_times);
const clock_pattern = /^(0[0-9]|1[0-9]|2[0-3]):[0-5][0-9]$/;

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
		const fallback = native && match(padded, clock_pattern) ? padded : default_times[action];
		const scheduled = options?.[action + '_time'] ?? fallback;
		const enabled = options ? options[action + '_enabled'] == '1' : geo ? native : subscription.managed;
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
		return item.enabled && item.ready && !item.native && item.scheduled <= current &&
			+(last[action]?.auto_day ?? 0) < day(clock);
	});
}

function record(action, state, started, tick) {
	const last = history();
	last[action] = {
		at: started, state, automatic: tick != null,
		auto_day: tick != null ? day(localtime(tick)) : last[action]?.auto_day ?? 0
	};
	return writefile(status_file + '.next', sprintf('%J\n', last)) &&
		rename(status_file + '.next', status_file);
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
	if (!ctx.commit(config)) {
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

export { actions, entries, due, record, save };
