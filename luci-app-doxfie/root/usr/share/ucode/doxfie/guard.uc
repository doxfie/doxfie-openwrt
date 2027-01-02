'use strict';

import { open, popen, readfile, rename, stat, unlink, writefile } from 'fs';
import { countries } from 'doxfie.countries';

const conf = 'passwall2';
const saved = '/etc/doxfie-guard.json';
const dir = '/tmp/doxfie-guard';
const status_file = dir + '/status';
const link_file = dir + '/link';
// PassWall2 removes this directory on stop, so a missing mark means that the VPN has restarted.
const mark = '/tmp/etc/passwall2/doxfie-guard';
const silent_after = 300;

const country_name = code => code ? countries[code] ?? code : null;
const uptime = () => int(readfile('/proc/uptime') ?? '0');

// PassWall2 writes this file right before it starts Xray. Older versions use the short name.
const build = () => stat('/tmp/etc/passwall2/acl/acl_default.json') ?? stat('/tmp/etc/passwall2/acl/default.json');

function log(level, message) {
	system("logger -t doxfie-guard -p daemon." + level + " '" + message + "'");
}

function read(path) {
	try {
		const value = json(readfile(path));
		return type(value) == 'object' ? value : {};
	} catch {
		return {};
	}
}

// The files hold the bot token. A failed write must not replace a complete file.
function write(path, value) {
	const text = sprintf('%J', value);
	const file = open(path + '.next', 'w', 0600);
	const written = file?.write(text);
	if (file?.close() && written == length(text) && rename(path + '.next', path))
		return true;
	unlink(path + '.next');
	return false;
}

function locked(name, mode, action) {
	system('umask 077; mkdir -p ' + dir);
	const file = open(dir + '/' + name, 'w', 0600);
	if (!file?.lock(mode))
		return null;
	let result;
	try {
		result = action();
	} catch (error) {
		file.close();
		die(error);
	}
	file.close();
	return result;
}

// The panel and the minute check both change the settings. Return false from edit to leave them as is.
function update(edit) {
	return locked('lock', 'x', () => {
		const value = read(saved);
		if (edit(value) === false)
			return false;
		return length(value) ? write(saved, value) : !stat(saved) || unlink(saved);
	});
}

function clock(at) {
	const then = localtime(at);
	const now = localtime(time());
	return (then.year == now.year && then.yday == now.yday ? '' : sprintf('%02d.%02d в ', then.mday, then.mon)) +
		sprintf('%02d:%02d', then.hour, then.min);
}

// The Kill switch of the Claude rule also keeps its country. There is no separate setting for that.
const enabled = active => active?.protocol == '_shunt' && active.type == 'Xray' && !!active.dx_claude &&
	active.dx_claude_dof_strict == '1';

// Only one server has a country of its own. Its name survives a subscription update, its id does not.
function subject(ctx, active) {
	if (active?.protocol != '_shunt' || active.type != 'Xray' || !active.dx_claude)
		return { state: 'none' };
	if (active.dx_claude == '_blackhole')
		return { state: enabled(active) ? 'blocked' : 'none' };
	const node = substr(active.dx_claude, 0, 1) != '_' ? ctx.get_all(conf, active.dx_claude) : null;
	if (node?.protocol == '_balancing')
		return { state: 'auto' };
	if (!node?.address)
		return { state: 'none' };
	return { state: 'server', key: sprintf('%J', [node.remarks,
		node.add_mode == '2' ? node.group : node.address + ':' + node.port]) };
}

function socks(ctx) {
	const port = ctx.get(conf, '@global[0]', 'node_socks_port') ?? '1070';
	if (ctx.get(conf, '@global[0]', 'enabled') != '1' ||
		!match(port, /^[0-9]{1,5}$/) || +port < 1 || +port > 65535)
		return null;

	const listeners = readfile('/proc/net/tcp') ?? '';
	const local = sprintf(':%04X', +port);
	for (let line in split(listeners, '\n')) {
		const entry = match(line, /\s[0-9]+:\s+(0100007F|00000000)(:[0-9A-F]{4})\s+\S+\s+0A\s/);
		if (entry?.[2] == local)
			return 'socks5h://127.0.0.1:' + (+port);
	}
	return null;
}

function trace(host, proxy) {
	const process = popen('curl --disable --silent --noproxy "" --proto "=https" --proxy ' + proxy +
		' --connect-timeout 5 --max-time 8 --max-filesize 4096 https://' + host + '/cdn-cgi/trace 2>/dev/null', 'r');
	const answer = '\n' + (process?.read(4096) ?? '');
	const ok = process?.close() == 0;
	const code = ok ? match(answer, /\nloc=([A-Z][A-Z0-9])(\r?\n|$)/)?.[1] : null;
	// Cloudflare reports XX when it does not know the country.
	if (!code || code == 'XX')
		return null;
	// The address goes to the log through the shell, so nothing else may pass.
	return { country: code, ip: match(answer, /\nip=([0-9A-Fa-f.:]{3,45})(\r?\n|$)/)?.[1] };
}

// Messages look like the ones from our Alertmanager. Without Telegram Premium the plain emoji is shown.
const headings = {
	alarm: '<tg-emoji emoji-id="5420323339723881652">🔴</tg-emoji> <b>КРИТИЧНО</b>',
	warning: '<tg-emoji emoji-id="5447644880824181073">⚠️</tg-emoji> <b>ПРОБЛЕМА</b>',
	resolved: '<tg-emoji emoji-id="5339112148175959615">✅</tg-emoji> <b>ВОССТАНОВЛЕНО</b>'
};

const message = (kind, title, quote, note) => headings[kind] + ' · ' + title +
	'\n\n<blockquote>' + quote + '</blockquote>' + (note ? '\n\n' + note : '');

const flag = code => join('', map(split(code, ''), letter => chr(0xF0, 0x9F, 0x87, 0xA6 + ord(letter) - 65)));
const flagged = code => (match(code, /^[A-Z]{2}$/) ? flag(code) + ' ' : '') + country_name(code);

// Both addresses, or only the new one after a reboot.
function addresses_seen(before, now) {
	if (!now)
		return null;
	return !before ? now : before == now ? now + ' (не изменился)' : before + ' → ' + now;
}

function lasted(since) {
	const minutes = int((time() - since) / 60);
	return minutes < 1 ? 'меньше минуты' : minutes < 60 ? minutes + ' мин' : int(minutes / 60) + ' ч ' + minutes % 60 + ' мин';
}

// The token is part of the address. Keep it out of the process list.
function telegram(token, method, body, proxy, seconds) {
	const path = dir + '/' + hexenc(readfile('/dev/urandom', 8));
	let reply = null;
	if (write(path + '.body', body) && writefile(path + '.conf',
		'url = "https://api.telegram.org/bot' + token + '/' + method + '"\n')) {
		const process = popen('umask 077; curl --disable --silent --noproxy "" --proto "=https" --proxy ' + proxy +
			' --connect-timeout 5 --max-time ' + (seconds ?? 10) + ' --max-filesize 262144 --config ' + path + '.conf' +
			' --header "Content-Type: application/json" --data-binary @' + path + '.body 2>/dev/null', 'r');
		try {
			reply = json(process.read(262144));
		} catch {}
		process?.close();
	}
	unlink(path + '.conf');
	unlink(path + '.body');
	return type(reply?.ok) == 'bool' ? reply : null;
}

function telegram_error(reply) {
	if (!reply)
		return 'Telegram не ответил через VPN. Попробуй еще раз';
	if (reply.error_code == 401 || reply.error_code == 404)
		return 'Токен не подошел. Скопируй его из @BotFather еще раз';
	if (reply.error_code == 409)
		return 'Бот занят другой программой. Создай для роутера отдельного';
	if (reply.error_code == 403 || reply.error_code == 400)
		return 'Бот не может написать получателю. Подключи Telegram заново';
	return 'Telegram вернул ошибку. Попробуй еще раз';
}

const no_vpn = 'VPN не работает, а Telegram открывается через него. Включи VPN';

function block(on) {
	return system(on ? "nft add element inet fw4 doxfie_guard_on '{ ipv4, ipv6 }' 2>/dev/null" :
		'nft flush set inet fw4 doxfie_guard_on 2>/dev/null') == 0;
}

function addresses(name) {
	const process = popen('nft -j list set inet fw4 ' + name + ' 2>/dev/null', 'r');
	let set;
	try {
		set = filter(json(process.read(1048576)).nftables, item => item.set)[0].set;
	} catch {}
	process?.close();
	return map(filter(set?.elem ?? [], item => item.elem),
		item => ({ value: item.elem.val, age: set.timeout - item.elem.expires }));
}

function change(action, name, list) {
	if (length(list))
		system('nft ' + action + ' element inet fw4 ' + name + " '{ " + join(', ', map(list, item => item.value)) + " }' 2>/dev/null");
}

// A page opened before the guard was switched on may not ask for its address again.
function seed() {
	for (let family in [4, 6])
		change('add', 'doxfie_guard_' + family, addresses('doxfie_dynamic_' + family));
}

// After a restart Xray gives the same FakeDNS addresses to other sites. dnsmasq has already
// added the new ones, so remove only the addresses that are older than the running Xray.
function prune() {
	const age = time() - (build()?.mtime ?? time());
	for (let name in ['doxfie_guard_4', 'doxfie_guard_6'])
		change('delete', name, filter(addresses(name), item => item.age > age + 1));
}

function deliver(config, status, proxy) {
	while (length(status.outbox)) {
		const reply = telegram(config.bot.token, 'sendMessage', { chat_id: config.bot.chat, parse_mode: 'HTML', text: status.outbox[0] }, proxy);
		// Without an answer or with a temporary error try again in a minute.
		if (!reply || (!reply.ok && (reply.error_code == 429 || reply.error_code >= 500)))
			return;
		if (!reply.ok)
			log('err', 'Telegram не принял сообщение, код ' + int(reply.error_code));
		status.undelivered = !reply.ok;
		shift(status.outbox);
	}
}

function check(ctx, active) {
	const before = read(saved);
	const target = subject(ctx, active);
	const build_id = () => {
		const file = build();
		return file ? file.inode + ':' + file.mtime : null;
	};
	const built = build_id();
	const status = read(status_file);
	const vpn = ctx.get(conf, '@global[0]', 'enabled') == '1';
	const on = enabled(active);
	const watching = on && vpn && target.state == 'server';
	const proxy = watching ? socks(ctx) : null;
	// Until PassWall2 rebuilds the configuration Xray keeps using the previous server.
	const changed = watching && before.key != target.key && (status.built != built || !before.key);
	let seen = proxy ? trace('claude.ai', proxy) : null;
	if (seen && !changed && !before.alarm && before.country && seen.country != before.country) {
		const second = trace('api.anthropic.com', proxy);
		if (second?.country == before.country)
			seen = second;
	}
	const country = seen?.country;
	const ips = addresses_seen(status.ip, seen?.ip);
	const ip_log = ips ? ', IP ' + ips : '';
	// Telegram turns a plain address into a link.
	const ip_line = ips ? '\nIP ' + replace(ips, /[0-9A-Fa-f.:]{3,45}/g, '<code>$&</code>') : '';
	if (build_id() != built)
		return;

	status.outbox ??= [];
	const say = text => {
		if (!before.bot)
			return;
		push(status.outbox, text);
		status.outbox = slice(status.outbox, -10);
	};
	const applied = update(config => {
		// The user has changed something during the request. The next check starts from the new settings.
		if (config.key != before.key || config.country != before.country ||
			config.bot?.chat != before.bot?.chat || !!config.alarm != !!before.alarm)
			return false;
		const original = sprintf('%J', config);
		if (!watching) {
			delete status.failing;
			delete status.silent;
			if (!on) {
				delete config.key;
				delete config.country;
				delete config.alarm;
			} else if (vpn) {
				delete config.alarm;
			}
		} else {
			if (changed) {
				config.key = target.key;
				delete config.country;
				delete config.alarm;
			}
			status.built = built;
			if (!country) {
				status.failing ??= { uptime: uptime(), at: time() };
				if (!config.alarm && !status.silent && uptime() - status.failing.uptime >= silent_after) {
					status.silent = true;
					log('warn', 'Не удается проверить страну Claude');
					say(message('warning', 'Claude', '<b>Не удается проверить страну</b>\nНет ответа с ' + clock(status.failing.at),
						'Claude не закрыт, роутер повторит проверку сам'));
				}
			} else {
				if (!config.country) {
					config.country = country;
				} else if (country == config.country) {
					if (config.alarm) {
						log('info', 'Страна Claude вернулась: ' + country + ip_log);
						say(message('resolved', 'Claude открыт', '<b>Страна сервера вернулась</b>\n' + flagged(country) +
							' · длилось ' + lasted(config.alarm.at) + ip_line));
						delete config.alarm;
						delete status.silent;
					}
				} else if (!config.alarm) {
					config.alarm = { country, at: time() };
				} else {
					config.alarm.country = country;
				}
				if (status.silent && !config.alarm)
					say(message('resolved', 'Claude', '<b>Проверка страны снова работает</b>\n' + flagged(country) +
						(status.failing ? ' · длилось ' + lasted(status.failing.at) : '')));
				delete status.failing;
				delete status.silent;
				status.checked = time();
				status.ip = seen.ip;
			}
		}
		const closed = block(!!config.alarm);
		if (config.alarm && !before.alarm) {
			log('warn', (closed ? 'Страна Claude сменилась, Claude закрыт: ' : 'Страна Claude сменилась, закрыть Claude не удалось: ') + country + ip_log);
			say(message('alarm', closed ? 'Claude закрыт' : 'Claude не закрыт', '<b>Страна сервера сменилась</b>\n' +
				flagged(config.country) + ' → ' + flagged(country) + ' · ' + clock(config.alarm.at) + ip_line,
				closed ? 'Откроется сам, когда страна вернется' :
					'Закрыть не удалось, не открывай Claude, пока страна не вернется'));
		}
		return sprintf('%J', config) != original;
	});
	if (stat('/tmp/etc/passwall2') && (!watching || country || time() - (build()?.mtime ?? 0) > 60)) {
		prune();
		writefile(mark, '');
	}
	// Save the message first: a reboot of the VPN can interrupt the delivery.
	write(status_file, status);
	if (length(status.outbox) && before.bot && proxy) {
		deliver(before, status, proxy);
		write(status_file, status);
	}
	return applied;
}

// The minute check skips its turn while another one is still running.
function run(ctx, active, wait) {
	return locked('run', wait ? 'x' : 'xn', () => check(ctx, active));
}

// A new start remembers the current country again.
function reset() {
	return update(config => {
		delete config.key;
		delete config.country;
		delete config.alarm;
		block(false);
		unlink(status_file);
	});
}

function allow(country) {
	return update(config => {
		if (type(country) != 'string' || config.alarm?.country != country)
			return false;
		config.country = country;
		delete config.alarm;
		block(false);
		log('info', 'Новая страна Claude разрешена: ' + country);
	});
}

function recheck() {
	unlink(mark);
}

function connect(token) {
	if (type(token) != 'string' || !match(token, /^[0-9]{5,16}:[A-Za-z0-9_-]{30,64}$/))
		return { state: 'invalid', message: 'Это не похоже на токен. Скопируй его из @BotFather целиком' };
	const code = hexenc(readfile('/dev/urandom', 16));
	system('umask 077; mkdir -p ' + dir);
	if (length(code) != 32 || !write(link_file, { token, code, state: 'checking', until: uptime() + 900 }) ||
		system('(umask 077; /usr/bin/ucode /usr/libexec/doxfie-guard --link) </dev/null >/dev/null 2>&1 &') != 0) {
		unlink(link_file);
		return { state: 'failed' };
	}
	return { state: 'done' };
}

function cancel() {
	unlink(link_file);
	return { state: 'done' };
}

// Only the person who opened the link from the panel knows the code, so nobody else becomes the recipient.
function recipient(updates, code) {
	for (let item in updates) {
		const message = item?.message;
		if (message?.text == '/start ' + code && message.chat?.type == 'private' && type(message.chat.id) == 'int')
			return { chat: message.chat.id, user: substr(trim(join(' ', filter([message.from?.first_name, message.from?.last_name],
				part => type(part) == 'string'))), 0, 128) };
	}
	return null;
}

function wait_recipient(ctx) {
	const link = read(link_file);
	// Another tab may have cancelled the connection or started a new one.
	const current = () => link.code && read(link_file).code == link.code;
	const fail = error => {
		if (current())
			write(link_file, { state: 'failed', error });
	};
	if (link.state != 'checking')
		return;
	let proxy = socks(ctx);
	if (!proxy)
		return fail(no_vpn);
	const me = telegram(link.token, 'getMe', {}, proxy);
	if (!me?.ok || !match(me.result?.username ?? '', /^[A-Za-z0-9_]+$/))
		return fail(telegram_error(me));
	if (!current())
		return;
	link.name = me.result.username;
	link.state = 'wait';
	write(link_file, link);

	let offset = 0;
	let conflicts = 0;
	while (current()) {
		if (uptime() > link.until)
			return fail('Время ожидания вышло. Подключи бота еще раз');
		const reply = (proxy = socks(ctx)) && telegram(link.token, 'getUpdates',
			{ offset, limit: 50, timeout: 10, allowed_updates: ['message'] }, proxy, 18);
		if (!reply?.ok) {
			// A cancelled attempt may hold its last request for a few seconds.
			if (reply?.error_code == 401 || (reply?.error_code == 409 && ++conflicts > 6))
				return fail(telegram_error(reply));
			system('sleep 3');
			continue;
		}
		conflicts = 0;
		for (let item in reply.result)
			offset = max(offset, item.update_id + 1);
		const found = recipient(reply.result, link.code);
		if (!found)
			continue;
		telegram(link.token, 'getUpdates', { offset, limit: 1, timeout: 0 }, proxy);
		if (!current())
			return;
		if (!update(config => { config.bot = { token: link.token, name: link.name, ...found }; }))
			return fail('Не удалось сохранить настройки');
		unlink(status_file);
		unlink(link_file);
		telegram(link.token, 'sendMessage', { chat_id: found.chat, parse_mode: 'HTML',
			text: '✅ <b>РОУТЕР ПОДКЛЮЧЕН</b>\n\n<blockquote>Напишу, если Kill switch закроет Claude из-за смены страны</blockquote>' }, proxy);
		return;
	}
}

function test(ctx) {
	const bot = read(saved).bot;
	if (!bot)
		return { state: 'conflict' };
	const proxy = socks(ctx);
	if (!proxy)
		return { state: 'failed', message: no_vpn };
	const reply = telegram(bot.token, 'sendMessage', { chat_id: bot.chat, parse_mode: 'HTML',
		text: '✅ <b>ПРОВЕРКА СВЯЗИ</b>\n\n<blockquote>Сообщения от роутера доходят</blockquote>' }, proxy);
	return reply?.ok ? { state: 'done' } : { state: 'failed', message: telegram_error(reply) };
}

// The Kill switch keeps watching the country without Telegram.
function disconnect() {
	unlink(link_file);
	return update(config => { delete config.bot; });
}

// The token never leaves the router.
function view(ctx, find_active) {
	const config = read(saved);
	const link = read(link_file);
	const bot = config.bot ? { state: 'on', name: config.bot.name, user: config.bot.user } :
		link.state ? { state: link.state, name: link.name, error: link.error,
			url: link.state == 'wait' ? 'https://t.me/' + link.name + '?start=' + link.code : null } : { state: 'off' };
	const active = find_active(ctx);
	const target = subject(ctx, active).state;
	if (target == 'none' || target == 'blocked')
		return { state: target, bot };
	if (!enabled(active))
		return { state: 'off', bot };
	if (target == 'auto')
		return { state: 'ok', auto: true, bot };
	const status = read(status_file);
	bot.undelivered = !!status.undelivered;
	return {
		state: config.alarm ? 'alarm' : status.silent ? 'silent' : 'ok',
		country: country_name(config.country),
		checked: status.checked ? clock(status.checked) : null,
		since: config.alarm ? clock(config.alarm.at) : status.failing ? clock(status.failing.at) : null,
		alarm: config.alarm ? { code: config.alarm.country, country: country_name(config.alarm.country) } : null,
		bot
	};
}

export { socks, run, enabled, reset, seed, allow, recheck, connect, cancel, recipient, wait_recipient, test, disconnect, view, subject };
