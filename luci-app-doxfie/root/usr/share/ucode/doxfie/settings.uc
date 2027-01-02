'use strict';

import { access, open, rename, readfile, writefile, glob, popen, stat, unlink } from 'fs';
import { cursor } from 'uci';
import * as dns from 'doxfie.dns';
import * as geo from 'doxfie.geo';
import * as guard from 'doxfie.guard';
import * as store from 'doxfie.store';
import * as updates from 'doxfie.updates';

const conf = 'passwall2';
const bundled = '/usr/share/doxfie/presets.json';
const cached = '/etc/doxfie-presets.json';
const events = '/var/run/doxfie-operation';
const managed_subscription = 'doxfie_subscription';
const helper = '/usr/libexec/doxfie-worker';

function set_options(ctx, config, id, values) {
	for (let key in values) {
		const old = ctx.get(config, id, key);
		const next = values[key];
		if (next == null || next === '' || (type(next) == 'array' && !length(next))) {
			if (old != null && !ctx.delete(config, id, key))
				return false;
		} else if (sprintf('%J', old) != sprintf('%J', next) && !ctx.set(config, id, key, next)) {
			return false;
		}
	}
	return true;
}

function hostname(value) {
	return type(value) == 'string' && length(value) <= 253 &&
		match(value, /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/);
}

function proxy_host(value) {
	if (type(value) != 'string')
		return null;
	const host = lc(replace(trim(value), /^\[([0-9a-fA-F:.]+)\]$/, '$1'));
	return iptoarr(host) || hostname(host) ? host : null;
}

function proxy_port(value) {
	return type(value) == 'string' && match(value, /^[0-9]{1,5}$/) && +value >= 1 && +value <= 65535;
}

function proxy_kind(node) {
	const secure = node.tls == '1' || node.stream_security == 'tls';
	return node.protocol == 'socks' ? 'socks5' : secure ? 'https' : 'http';
}

function proxy_sni(node) {
	const name = proxy_host(node.tls_serverName || node.address);
	return hostname(name) ? name : null;
}

function is_personal_proxy(node) {
	if (node?.['.type'] != 'nodes' || node.type != 'Xray' ||
		index(['http', 'socks'], node.protocol) < 0 ||
		(node.transport && index(['tcp', 'raw'], node.transport) < 0) ||
		(node.tcp_guise && node.tcp_guise != 'none') || node.reality == '1' ||
		(node.stream_security && index(['none', 'tls'], node.stream_security) < 0))
		return false;
	const tls = node.tls == '1' || node.stream_security == 'tls';
	return (!tls || (node.protocol == 'http' && proxy_sni(node) && node.tls_allowInsecure != '1' &&
		!node.tls_CertByName && !node.tls_pinSHA256 && node.tls_certificate != '1' && node.ech != '1')) &&
		node.group == 'proxy' && node.add_mode != '2' &&
		(!node.chain_proxy || node.chain_proxy == '0') &&
		proxy_host(node.address) && proxy_port(node.port);
}

// Regional-indicator pairs are eight UTF-8 bytes, followed by a single country name.
function country_label(name) {
	for (let offset in [0, 4]) {
		if (substr(name, offset, 3) != '\xf0\x9f\x87' || ord(name, offset + 3) < 166 || ord(name, offset + 3) > 191)
			return false;
	}
	if (substr(name, 8, 1) != ' ' || length(name) < 11 || (length(name) - 9) % 2)
		return false;
	for (let pos = 9; pos < length(name); pos += 2) {
		const lead = ord(name, pos);
		const tail = ord(name, pos + 1);
		if ((lead != 208 && lead != 209) || tail < 128 || tail > 191)
			return false;
	}
	return true;
}

function is_server(node) {
	return node?.['.type'] == 'nodes' && !is_personal_proxy(node) && type(node.address) == 'string' &&
		length(node.address) > 0 && type(node.remarks) == 'string' &&
		(index(node.remarks, '[RU-bridge]') >= 0 || node.doxfie_country == '1' || country_label(node.remarks));
}

function route_nodes(ctx) {
	const nodes = [];
	const proxies = [];
	ctx.foreach(conf, 'nodes', node => {
		if (is_personal_proxy(node))
			push(proxies, node);
		else if (is_server(node))
			push(nodes, node);
	});
	return { nodes, proxies };
}

function active_profile(ctx) {
	const id = ctx.get(conf, '@global[0]', 'node');
	return id ? ctx.get_all(conf, id) : null;
}

function auto_group(node) {
	return node.group || 'default';
}

// A subscription refresh can assign new ids. Only a unique match is safe.
function renewed_server(nodes, name, group) {
	if (!name)
		return null;
	const matching = filter(nodes, node => node.remarks == name && auto_group(node) == group);
	return length(matching) == 1 ? matching[0]['.name'] : null;
}

function excluded_from_auto(node) {
	if (node?.doxfie_exclude_from_auto != null)
		return node.doxfie_exclude_from_auto == '1';
	// Older subscriptions and manually configured travel exits have no marker.
	return node?.remarks == '🇷🇺 Россия';
}

function auto_peer(node) {
	return !excluded_from_auto(node) && node.type == 'Xray' && node.protocol && !match(node.protocol, /^_/) && !node.chain_proxy;
}

// 1.1.30-r1 could already have added the travel exit. Preserve all other members and their order.
function migrate_auto(ctx) {
	let ok = true;
	ctx.foreach(conf, 'nodes', node => {
		const id = node['.name'];
		if (!node.doxfie_owner || id != 'doxfie_auto_' + node.doxfie_owner ||
			node.protocol != '_balancing' || node.node_add_mode != 'manual')
			return;
		const peers = type(node.balancing_node) == 'array' ? node.balancing_node :
			node.balancing_node ? [node.balancing_node] : [];
		const keep = filter(peers, peer => !excluded_from_auto(ctx.get_all(conf, peer)));
		const dropFallback = node.fallback_node && excluded_from_auto(ctx.get_all(conf, node.fallback_node));
		if (length(keep) == length(peers) && !dropFallback)
			return;
		if (!length(keep) || !set_options(ctx, conf, id, {
			balancing_node: keep, fallback_node: dropFallback ? null : node.fallback_node
		}))
			ok = false;
	});
	return ok;
}

// Only ids and labels go to LuCI. The worker never accepts probe URLs from clients.
const service_checks = [
	{ id: 'youtube', label: 'YouTube', url: 'https://www.youtube.com/generate_204' },
	{ id: 'telegram', label: 'Telegram', url: 'https://telegram.org/' },
	{ id: 'chatgpt', label: 'ChatGPT', url: 'https://chatgpt.com/' },
	{ id: 'instagram', label: 'Instagram', url: 'https://www.instagram.com/' },
	{ id: 'google', label: 'Поиск Google', url: 'https://www.google.com/' },
	{ id: 'gosuslugi', label: 'Госуслуги', url: 'https://www.gosuslugi.ru/' }
];

function proxy_public(node) {
	const authenticated = !!(node.username || node.password);
	const kind = proxy_kind(node);
	const sni = kind == 'https' ? proxy_sni(node) : null;
	return {
		id: node['.name'], name: node.remarks || node['.name'], host: node.address,
		port: +node.port, authenticated, kind, sni,
		revision: sprintf('%J', [node.remarks, node.address, node.port, authenticated, kind, sni, node.doxfie_proxy_revision])
	};
}

function proxy_node(ctx, data) {
	if (type(data.id) != 'string' || !match(data.id, /^[a-zA-Z0-9_]{1,64}$/))
		return null;
	const node = ctx.get_all(conf, data.id);
	return is_personal_proxy(node) && proxy_public(node).revision === data.revision ? node : null;
}

function valid_proxy_auth(username, password, kind) {
	const max_length = kind == 'socks5' ? 255 : 1024;
	return type(username) == 'string' && type(password) == 'string' &&
		length(username) <= max_length && length(password) <= max_length &&
		!match(username, /[[:cntrl:]]/) && (kind == 'socks5' || index(username, ':') < 0) &&
		!match(password, /[[:cntrl:]]/) &&
		(!!username == !!password);
}

function proxy_draft(ctx, data) {
	if (length(ctx.changes(conf) ?? {}))
		return { state: 'conflict' };
	const name = type(data.name) == 'string' ? trim(data.name) : '';
	const host = proxy_host(data.host);
	const port = type(data.port) == 'int' ? '' + data.port : '';
	const kind = data.kind ?? 'http';
	const tls = kind == 'https';
	const sni = tls ? proxy_sni({ address: host, tls_serverName: data.sni }) : null;
	if (!name || length(name) > 160 || match(name, /[[:cntrl:]]|RU-bridge/i) || !host || !proxy_port(port) ||
		index(['http', 'https', 'socks5'], kind) < 0 || (tls && !sni) ||
		index(['keep', 'set', 'none'], data.auth) < 0 ||
		(data.auth == 'set' && (!data.username || !valid_proxy_auth(data.username, data.password, kind))))
		return { state: 'invalid' };
	const editing = data.id !== '';
	const previous = editing ? proxy_node(ctx, data) : null;
	if (editing && !previous)
		return { state: 'conflict' };
	// Never forward stored credentials to a different endpoint from a draft.
	if (data.auth == 'keep' && (!previous || previous.address != host || +previous.port != +port ||
		proxy_kind(previous) != kind || (tls && proxy_sni(previous) != sni)))
		return { state: 'invalid', message: 'Для нового адреса или типа прокси введи логин и пароль заново' };
	const username = data.auth == 'keep' ? previous?.username : data.auth == 'set' ? data.username : null;
	const password = data.auth == 'keep' ? previous?.password : data.auth == 'set' ? data.password : null;
	if (!valid_proxy_auth(username ?? '', password ?? '', kind))
		return { state: 'invalid' };
	return { state: 'valid', name, host, port, kind, sni, username, password, previous };
}

function proxy_locked(ctx, id) {
	let locked = false;
	ctx.foreach(conf, 'nodes', node => {
		for (let option in node)
			if (match(option, /_dof_lock$/) && node[option] == '1' && node[replace(option, /_dof_lock$/, '')] == id)
				locked = true;
	});
	return locked;
}

function save_proxy(ctx, data) {
	const draft = proxy_draft(ctx, data);
	if (draft.state != 'valid')
		return draft;
	const name = draft.name, host = draft.host, port = draft.port, kind = draft.kind;
	const sni = draft.sni, username = draft.username, password = draft.password;
	const previous = draft.previous, editing = !!previous, tls = kind == 'https';
	if (previous && previous.remarks == name && previous.address == host && previous.port == port &&
		proxy_kind(previous) == kind && (!tls || proxy_sni(previous) == sni) &&
		(previous.username || '') == (username || '') && (previous.password || '') == (password || ''))
		return { state: 'done', id: data.id, restart: false };
	// Renaming is safe. Another address or login can change the country of a locked service.
	if (previous && (previous.address != host || +previous.port != +port || proxy_kind(previous) != kind ||
		(tls && proxy_sni(previous) != sni) || (previous.username || '') != (username || '') ||
		(previous.password || '') != (password || '')) && proxy_locked(ctx, data.id))
		return { state: 'locked' };
	const uuid = !editing ? replace(trim(readfile('/proc/sys/kernel/random/uuid') ?? ''), /-/g, '') : null;
	const id = editing ? data.id : 'doxfie_proxy_' + uuid;
	if ((!editing && (!match(uuid, /^[a-f0-9]{32}$/) || ctx.get_all(conf, id) || !ctx.set(conf, id, 'nodes'))) ||
		!set_options(ctx, conf, id, {
			type: 'Xray', protocol: kind == 'socks5' ? 'socks' : 'http',
			group: 'proxy', remarks: name, address: host, port,
			...(tls ? { transport: 'raw', tls: '1', stream_security: 'tls', tls_serverName: sni, tls_allowInsecure: '0' } :
				{ tls: null, stream_security: null, tls_serverName: null, tls_allowInsecure: null }),
			username, password, doxfie_proxy_revision: '' + (1 + (+previous?.doxfie_proxy_revision || 0)),
			...(!editing ? { add_mode: '0' } : {})
		}))
		return { state: 'failed' };
	return { state: 'valid', id, restart: editing };
}

function configure_xray(ctx, data, staged_proxy) {
	if (type(data.enabled) != 'bool' || type(data.expected) != 'bool')
		return { state: 'invalid' };
	const current = ctx.get_all(conf, '@global_xray[0]');
	if ((!staged_proxy && length(ctx.changes(conf) ?? {})) || !current || (current.sniffing_override_dest == '1') != data.expected)
		return { state: 'conflict' };
	if (data.enabled == data.expected)
		return { state: 'done' };
	return ctx.set(conf, current['.name'], 'sniffing_override_dest', data.enabled ? '1' : '0') ?
		{ state: 'valid', restart: true } : { state: 'failed' };
}

function domain_rule(rule) {
	return type(rule) == 'string' && (match(rule, /^geosite:[a-zA-Z0-9][a-zA-Z0-9@!._-]*$/) ||
		(index(rule, 'domain:') == 0 && hostname(substr(rule, 7))));
}

function ipv4_prefix(value) {
	if (type(value) != 'string' || !match(value, /^([0-9]{1,3}\.){3}[0-9]{1,3}\/[0-9]{1,2}$/))
		return false;
	const parts = split(value, '/'); const ip = parts[0]; const cidr = parts[1];
	return +cidr > 0 && +cidr <= 32 && !length(filter(split(ip, '.'), field => +field > 255));
}

function catalog(path) {
	try {
		const data = json(readfile(path));
		if (!data || type(data.version) != 'int' || type(data.presets) != 'array' ||
			!length(data.presets) || length(data.presets) > 30)
			return null;
		const found = {};
		for (let p in data.presets) {
			if (type(p.id) != 'string' || !match(p.id, /^[a-z][a-z0-9_]{0,25}$/) || found[p.id] ||
				p.id == 'custom' || index(p.id, 'list_') == 0 || (data.version >= 2 && p.id == 'other') ||
				type(p.name) != 'string' || type(p.icon) != 'string' ||
				type(p.domains) != 'array' || !length(p.domains) || length(p.domains) > 120 ||
				length(filter(p.domains, entry => !domain_rule(entry))) ||
				(p.ips && (type(p.ips) != 'array' || length(p.ips) > 120 ||
					length(filter(p.ips, ip => type(ip) != 'string' || !match(ip, /^geoip:[a-z0-9_!@-]+$/))))))
				return null;
			if (p.leak && (type(p.leak.domains) != 'array' || !length(p.leak.domains) ||
				length(filter(p.leak.domains, d => !hostname(d))) ||
				(p.leak.ipv4 && (type(p.leak.ipv4) != 'array' ||
					length(filter(p.leak.ipv4, ip => !ipv4_prefix(ip))))) ||
				(p.leak.ipv6 && (type(p.leak.ipv6) != 'array' || length(filter(p.leak.ipv6, ip => {
					const m = type(ip) == 'string' && match(ip, /^([0-9a-fA-F:]+)\/([0-9]{1,3})$/);
					return !m || index(m[1], ':') < 0 || +m[2] < 1 || +m[2] > 128;
				}))))))
				return null;
			found[p.id] = true;
		}
		return data;
	} catch {
		return null;
	}
}

function presets() {
	const initial = catalog(bundled);
	const update = catalog(cached);
	return update && (!initial || update.version > initial.version) ? update : initial;
}

function state() {
	try {
		const value = json(readfile(events));
		if (value.state == 'running' && time() - (stat(events)?.mtime ?? 0) > 900)
			return { state: 'failed', action: value.action };
		return value;
	} catch {
		return { state: 'idle' };
	}
}

function finish(value) {
	if (!writefile(events + '.next', sprintf('%J', store.explain(value))))
		return false;
	return system('mv -f /var/run/doxfie-operation.next /var/run/doxfie-operation') == 0;
}

function worker_alive() {
	for (let path in glob('/proc/[0-9]*/cmdline')) {
		if (index(split(readfile(path) ?? '', '\x00'), helper) >= 0)
			return true;
	}
	return false;
}

function launch(action, payload) {
	if (state().state == 'running')
		return { state: 'busy' };
	if (!access(helper))
		return { state: 'failed' };

	// The UI polls by the action it requested; 'apply' finishes under that name, so report it while running too.
	const shown = action == 'apply' && payload?.requested ? payload.requested : action;

	// RPC and cron launch the same locked worker. Never put subscription URLs in argv.
	const dir = '/tmp/doxfie-job';
	if (system('umask 077; mkdir ' + dir + ' 2>/dev/null') != 0) {
		// A killed worker leaves its lock behind; clear it only when no worker is running.
		if (time() - (stat(dir)?.mtime ?? time()) <= 5 || worker_alive() ||
			system('rm -rf /tmp/doxfie-job && umask 077 && mkdir /tmp/doxfie-job') != 0)
			return { state: 'busy' };
	}
	if (!writefile(dir + '/job', sprintf('%J', { action, ...payload })) ||
		!finish({ state: 'running', action: shown }) ||
		system('(umask 077; /usr/bin/ucode /usr/libexec/doxfie-worker) </dev/null >/dev/null 2>&1 &') != 0) {
		system('rm -f /tmp/doxfie-job/job; rmdir /tmp/doxfie-job');
		finish({ state: 'failed', action: shown });
		return { state: 'failed' };
	}
	return { state: 'running', action: shown };
}

const passwall_path = '/etc/config/passwall2';
const snapshot_limit = 1048576;

function restore_passwall(contents) {
	if (type(contents) != 'string' || !length(contents))
		return false;
	const next = passwall_path + '.doxfie-next';
	const file = open(next, 'w', 0600);
	if (!file)
		return false;
	const written = file.write(contents);
	if (file.close() && written == length(contents)) {
		// After a power cut the renamed file must not turn out empty.
		system('sync');
		if (rename(next, passwall_path))
			return true;
	}
	unlink(next);
	return false;
}

function passwall_snapshot() {
	const contents = readfile(passwall_path, snapshot_limit + 1);
	return contents && length(contents) <= snapshot_limit ? contents : null;
}

// A failed launch has no worker to undo the commit. Never restore a truncated file.
function commit_apply(ctx, requested, clock) {
	const previous = passwall_snapshot();
	if (!previous || !store.commit(ctx, conf))
		return { state: 'failed' };
	const job = launch('apply', { requested, previous, clock });
	if (job.state != 'running' && !restore_passwall(previous))
		return { state: 'failed', message: 'Не удалось восстановить настройки VPN. Проверь настройки PassWall2' };
	return job;
}

function subscription_sources(ctx) {
	const named = ctx.get_all(conf, managed_subscription);
	let current = named;
	const providers = [];
	ctx.foreach(conf, 'subscribe_list', sub => {
		if (!named && sub.doxfie_managed == '1')
			current = sub;
		if (sub.url && match(sub.url, /^https:\/\/sub\.doxfie\.top\//))
			push(providers, sub);
	});
	const configured = current?.['.type'] == 'subscribe_list' && !!current.url;
	return { current, configured, providers };
}

function subscription_link(ctx) {
	const sources = subscription_sources(ctx);
	const url = sources.configured ? sources.current.url :
		length(sources.providers) == 1 ? sources.providers[0].url : null;
	return type(url) == 'string' ? url : null;
}

function subscription_info(ctx) {
	const sources = subscription_sources(ctx);
	return {
		managed: !!sources.configured, refreshable: !!sources.configured || length(sources.providers) == 1,
		updated: +sources.current?.doxfie_updated || null,
		pending: !!readfile('/tmp/doxfie-sub-preview/info'),
		section: sources.configured ? sources.current['.name'] : null
	};
}

function supports_strict_shared(id) {
	return id == 'dx_claude';
}

// Only a protected rule with its own server can be locked: auto selection changes servers by design.
function preset_lockable(active, id) {
	const shared = type(active?.doxfie_shared_rules) == 'array' ? active.doxfie_shared_rules : [];
	return supports_strict_shared(id) && active?.[id + '_dof_strict'] == '1' && !!active[id] &&
		active[id] != '_blackhole' && (index(shared, id) < 0 || active.doxfie_shared_mode == 'manual');
}

function preset_rows(ctx, active, rules) {
	const list = [];
	for (let p in presets()?.presets ?? []) {
		const id = 'dx_' + p.id;
		const rule = ctx.get_all(conf, id);
		const owned = !rule || rule.doxfie_owner == '1';
		const route = active?.[id];
		const strict = active?.[id + '_dof_strict'] == '1';
		push(list, {
			id: p.id, name: p.name, icon: p.icon,
			default: !!p.default, required: !!p.required, strict_default: !!p.strict_default,
			protectable: supports_strict_shared(id) && !!p.leak, owned, enabled: !!route, strict,
			locked: active?.[id + '_dof_lock'] == '1', lockable: preset_lockable(active, id),
			target: rules[id]?.linked && active.doxfie_shared_mode != 'manual' ? '@shared' : route ?? '',
			blocked: route == '_blackhole', raw: route ?? '', linked: !!rules[id]?.linked
		});
	}
	return list;
}

function list_rule(rule) {
	return rule?.['.type'] == 'shunt_rules' && rule.doxfie_owner == '1' &&
		(rule.doxfie_list == '1' || rule['.name'] == 'dx_custom');
}

function fakedns_options(ctx, active, catalog) {
	const mappings = {};
	if (active?.protocol != '_shunt' || active.type != 'Xray')
		return mappings;
	const presets_ids = map((catalog ?? presets())?.presets ?? [], preset => 'dx_' + preset.id);
	ctx.foreach(conf, 'shunt_rules', rule => {
		const id = rule['.name'];
		if (rule.group != active.shunt_group || rule.doxfie_owner != '1' ||
			(!list_rule(rule) && index(presets_ids, id) < 0))
			return;
		// PassWall2's _default target inherits the profile's default outbound.
		const target = active[id] == '_default' ? active.default_node : active[id];
		const proxied = target && substr(target, 0, 1) != '_' && ctx.get(conf, target) == 'nodes';
		mappings[id + '_fakedns'] = proxied ? '1' : null;
		if (proxied)
			mappings.fakedns = '1';
	});
	// The profile switch may also be used by rules configured outside DoxfieVPN.
	return mappings;
}

function sync_rule_fakedns(ctx, profile_id, catalog) {
	const active = profile_id ? ctx.get_all(conf, profile_id) : null;
	return !active || set_options(ctx, conf, profile_id, fakedns_options(ctx, active, catalog));
}

function sync_profile_fakedns(ctx, catalog) {
	const profiles = [];
	ctx.foreach(conf, 'nodes', node => {
		if (node.type == 'Xray' && node.protocol == '_shunt')
			push(profiles, node['.name']);
	});
	for (let id in profiles) {
		if (!sync_rule_fakedns(ctx, id, catalog))
			return false;
	}
	return true;
}

function rules_revision() {
	const handle = popen('sha256sum /etc/config/passwall2 2>/dev/null', 'r');
	if (!handle)
		return null;
	const hash = match(handle.read(100) ?? '', /^[0-9a-f]{64}/)?.[0];
	return handle.close() == 0 ? hash : null;
}

function rule_entries(rule) {
	return filter(map(split((rule.domain_list ?? '') + '\n' + (rule.ip_list ?? ''), '\n'), value => trim(value)),
		value => value && substr(value, 0, 1) != '#');
}

function custom_lists(ctx, active, rules) {
	const list = [];
	if (active?.protocol != '_shunt')
		return list;
	ctx.foreach(conf, 'shunt_rules', rule => {
		if (!list_rule(rule) || rule.group != active.shunt_group)
			return;
		const id = rule['.name'];
		const raw = active[id];
		const item = {
			id, name: rule.remarks || (id == 'dx_custom' ? 'Свои сайты' : id),
			entries: rule_entries(rule), blocked: raw == '_blackhole',
			target: rules[id]?.linked && active.doxfie_shared_mode != 'manual' ? '@shared' : raw ?? rule.doxfie_target ?? '',
			strict: active[id + '_dof_strict'] == '1' || rule.doxfie_list_strict == '1'
		};
		if (id == 'dx_custom')
			unshift(list, item);
		else
			push(list, item);
	});
	return list;
}

function overlaps(ctx, active, id, entries) {
	const warnings = [];
	const cache = {};
	const deadline = time() + 8;
	let budget = 393216;
	let partial = false;
	if (!length(entries))
		return { warnings, partial };
	ctx.foreach(conf, 'shunt_rules', rule => {
		const rid = rule['.name'];
		if (rid == id || !active[rid] || rule.group != active.shunt_group || length(warnings) >= 20)
			return;
		const values = rule_entries(rule);
		for (let item in entries) {
			let found;
			for (let value in values) {
				if (item.value == value || geo.matches(item, value, [])) {
					found = value;
					break;
				}
				const type = item.kind == 'domain' ? 'geosite:' : item.kind == 'ip' ? 'geoip:' : null;
				if (!type || index(value, type) != 0)
					continue;
				if (!(value in cache)) {
					cache[value] = geo.category_rules(ctx, value, deadline, budget) ?? false;
					budget -= cache[value]?.bytes ?? 0;
				}
				if (!cache[value])
					partial = true;
				else if (geo.category_matches(item, cache[value])) {
					found = value;
					break;
				}
			}
			if (found)
				push(warnings, { value: item.value, name: rule.remarks || rid, match: found });
			if (length(warnings) >= 20)
				break;
		}
	});
	return { warnings, partial };
}

// Lets the page warn about used entries before they get into a draft.
function list_check(ctx, data) {
	const active = active_profile(ctx);
	if (active?.protocol != '_shunt' || active['.name'] != data.profile)
		return { state: 'conflict' };
	const entries = map(uniq(data.entries), geo.entry);
	if (length(filter(entries, item => !item)))
		return { state: 'invalid' };
	return { state: 'done', warnings: overlaps(ctx, active, data.id, entries).warnings };
}

// Callers validate eligibility separately. Shared rules follow the profile;
// a blocked rule must retain the identity it can safely reconnect to.
function strict_options(active, id, strict, target, node) {
	const pinned = strict && target != '@shared';
	const blocked = pinned && target == '_blackhole';
	const proxy = pinned && is_personal_proxy(node) ? target : null;
	return {
		[id + '_dof_strict']: strict ? '1' : null,
		[id + '_dof_name']: blocked ? active[id + '_dof_name'] : pinned ? node?.remarks : null,
		[id + '_dof_group']: blocked ? active[id + '_dof_group'] : pinned ? node?.group : null,
		[id + '_dof_proxy']: blocked ? active[id + '_dof_proxy'] : proxy
	};
}

function preset_lock(ctx, active, data) {
	const id = 'dx_' + data.id;
	if (type(data.id) != 'string' || type(data.locked) != 'bool' || !supports_strict_shared(id))
		return { state: 'invalid' };
	if (data.profile != active['.name'] || data.expected !== (active[id] ?? '') ||
		(data.locked && !preset_lockable(active, id)))
		return { state: 'conflict' };
	const options = { [id + '_dof_lock']: data.locked ? '1' : null };
	const shared = type(active.doxfie_shared_rules) == 'array' ? active.doxfie_shared_rules : [];
	if (data.locked && index(shared, id) >= 0) {
		// A locked rule must not follow the shared server.
		const node = ctx.get_all(conf, active[id]);
		if (node?.['.type'] != 'nodes')
			return { state: 'conflict' };
		options.doxfie_shared_rules = filter(shared, rule => rule != id);
		for (let key, value in strict_options(active, id, true, active[id], node))
			options[key] = value;
	}
	return { state: set_options(ctx, conf, active['.name'], options) && store.commit(ctx, conf) ? 'done' : 'failed' };
}

// The shield switches the Kill switch without a VPN restart: PassWall2 does not read these options.
function claude_protection(ctx, active, on) {
	const id = 'dx_claude';
	const shared = type(active.doxfie_shared_rules) == 'array' ? active.doxfie_shared_rules : [];
	const options = strict_options(active, id, on, index(shared, id) >= 0 ? '@shared' : active[id],
		ctx.get_all(conf, active[id]));
	const saved = set_options(ctx, conf, active['.name'], options) &&
		(!on || ctx.reorder(conf, id, 0)) && store.commit(ctx, conf);
	if (!saved)
		ctx.revert(conf);
	return saved;
}

function auto_used_elsewhere(ctx, profile, auto_id, linked, changes) {
	let referenced = false;
	ctx.foreach(conf, null, section => {
		// Doxfie device rules follow the balancer in place, so they never block its update.
		if (section['.type'] == 'acl_rule' && section.doxfie_owner == '1')
			return;
		for (let option in section) {
			if (match(option, /^\./) || (section['.name'] == profile &&
				(linked[option] || changes[option] || match(option, /^doxfie_shared_/))))
				continue;
			const value = section[option];
			if (value == auto_id || (type(value) == 'array' && index(value, auto_id) >= 0))
				referenced = true;
		}
	});
	return referenced;
}

// Resolve the subscription group on the router. Never take peer IDs from the browser.
function auto_plan(ctx, active, nodes) {
	const profile = active['.name'];
	const id = 'doxfie_auto_' + profile;
	const old = ctx.get_all(conf, id);
	if (old && (old['.type'] != 'nodes' || old.doxfie_owner != profile || old.protocol != '_balancing'))
		return null;
	const peers = filter(nodes, n => auto_peer(n) && n.port);
	const prior = type(old?.balancing_node) == 'array' ? old.balancing_node : [];
	const anchor = filter(peers, n => n['.name'] == old?.fallback_node)[0] ??
		filter(peers, n => index(prior, n['.name']) >= 0)[0] ??
		filter(peers, n => n['.name'] == active.doxfie_shared_target)[0] ?? peers[0];
	if (!anchor)
		return null;
	const group = auto_group(anchor);
	const ids = map(filter(peers, n => auto_group(n) == group), n => n['.name']);
	return { id, ids };
}

function prepare_auto(ctx, active, plan) {
	if (!plan)
		return false;
	const profile = active['.name'];
	const id = plan.id;
	const linked = {};
	const manual = active.doxfie_shared_mode == 'manual';
	const rules = type(active.doxfie_shared_rules) == 'array' ? active.doxfie_shared_rules : [];
	for (let key in rules)
		linked[key] = true;
	if (auto_used_elsewhere(ctx, profile, id, linked, {}))
		return false;
	// Keep old manual routes pinned, including strict rules and lists. Device ACLs retain their node.
	if (manual) {
		for (let key in rules) {
			const rule = ctx.get_all(conf, key);
			if (rule?.['.type'] != 'shunt_rules' || rule.group != active.shunt_group || rule.doxfie_owner != '1')
				continue;
			const target = active[key];
			if (target && target != active.doxfie_shared_target && target != '_blackhole')
				continue;
			if (list_rule(rule) && rule.doxfie_target == '@shared' &&
				!set_options(ctx, conf, key, { doxfie_target: target ?? active.doxfie_shared_target }))
				return false;
			if (active[key + '_dof_strict'] == '1' && supports_strict_shared(key)) {
				const node = target && ctx.get_all(conf, target);
				if (!set_options(ctx, conf, profile, {
					[key + '_dof_name']: node?.remarks ?? active.doxfie_shared_name,
					[key + '_dof_group']: node?.group ?? active.doxfie_shared_group
				}))
					return false;
			}
		}
	}
	return (ctx.get(conf, id) || ctx.set(conf, id, 'nodes')) && set_options(ctx, conf, id, {
		type: 'Xray', protocol: '_balancing', remarks: 'Doxfie: Автовыбор (' + profile + ')',
		doxfie_owner: profile, node_add_mode: 'manual', balancing_node: plan.ids,
		balancingStrategy: 'leastPing', fallback_node: null, useCustomProbeUrl: '1',
		probeUrl: 'http://www.gstatic.com/generate_204'
	}) && set_options(ctx, conf, profile, {
		doxfie_shared_mode: 'auto', doxfie_shared_target: id, doxfie_shared_rules: manual ? [] : rules,
		doxfie_shared_name: null, doxfie_shared_group: null
	});
}

function stage_list(ctx, active, data, allowed, shared_target, pending) {
	let id = data.id;
	const old = id ? ctx.get_all(conf, id) : null;
	if (id && (!list_rule(old) || old.group != active.shunt_group))
		return { state: 'conflict' };
	if (id) {
		let used_elsewhere = false;
		ctx.foreach(conf, 'nodes', node => {
			if (node['.name'] != data.profile && node.protocol == '_shunt' && node[id])
				used_elsewhere = true;
		});
		if (used_elsewhere)
			return { state: 'conflict', message: 'Список также используется в другом профиле PassWall2.' };
	}

	if (data.auto && !data.remove && data.target == '@shared') {
		const plan = auto_plan(ctx, active, route_nodes(ctx).nodes);
		if (!plan || plan.id != shared_target || !prepare_auto(ctx, active, plan))
			return { state: 'shared_conflict' };
		active = ctx.get_all(conf, data.profile);
	}
	const linked = filter(type(active.doxfie_shared_rules) == 'array' ? active.doxfie_shared_rules : [],
		rule => rule != id);
	if (data.remove) {
		if (!id || !ctx.delete(conf, id))
			return { state: 'failed' };
		const mappings = { doxfie_shared_rules: linked };
		for (let suffix in ['', '_dof_strict', '_fakedns', '_dof_name', '_dof_group', '_dof_proxy', '_proxy_tag'])
			mappings[id + suffix] = null;
		const saved = set_options(ctx, conf, data.profile, mappings) && sync_rule_fakedns(ctx, data.profile);
		return { state: saved ? 'valid' : 'failed', id };
	}

	const name = trim(data.name);
	if (!length(name) || length(name) > 160 || match(name, /[[:cntrl:]]/))
		return { state: 'invalid' };
	const parsed = map(uniq(data.entries), geo.entry);
	if (length(filter(parsed, item => !item)))
		return { state: 'invalid' };
	const original = old ? rule_entries(old) : [];
	const added = filter(parsed, item => index(original, item.value) < 0);
	const geo_error = geo.validate_codes(ctx, added);
	if (geo_error)
		return geo_error;
	const values = uniq(map(parsed, item => item.value));
	const domains = filter(values, value => match(value, /^(domain|full|geosite):/));
	const ips = filter(values, value => !match(value, /^(domain|full|geosite):/));
	const chosen = data.target == '@shared' ? shared_target : data.target;
	const node = allowed && chosen ? ctx.get_all(conf, chosen) : null;
	const blocked = data.strict && data.target == '_blackhole' && active[id] == '_blackhole';
	const same_direct = !data.strict && index(['_direct', '_default'], chosen) >= 0 && active[id] == chosen;
	if ((data.target == '@shared' && (data.strict || !shared_target)) ||
		(!blocked && !same_direct && (length(values) || data.target) && !node) ||
		(data.strict && (!length(values) || (active[id + '_dof_strict'] != '1' && old?.doxfie_list_strict != '1'))))
		return { state: data.target == '@shared' && !shared_target ? 'choose_shared' : 'invalid' };
	if (!id) {
		for (let i = 1; i <= 1000; i++) {
			const candidate = 'dx_list_' + i;
			if (!ctx.get(conf, candidate)) {
				id = candidate;
				break;
			}
		}
		if (!id || !ctx.set(conf, id, 'shunt_rules'))
			return { state: 'failed' };
	}
	if (length(values) && data.target == '@shared')
		push(linked, id);
	// A batch must check overlaps against the final contents of all lists.
	if (pending)
		push(pending, { id, added });
	const collisions = pending ? { warnings: [], partial: false } : overlaps(ctx, active, id, added);
	// The catalog reads above can take several seconds on the router.
	if (data.revision != rules_revision())
		return { state: 'conflict' };
	if (length(collisions.warnings) && !data.accept_overlap)
		return { state: 'list_overlap', warnings: collisions.warnings };
	if (!set_options(ctx, conf, id, {
		doxfie_owner: '1', doxfie_list: '1', doxfie_target: data.target == '@shared' ? '@shared' : chosen,
		doxfie_list_strict: data.strict ? '1' : null,
		remarks: name, group: active.shunt_group, domain_list: join('\n', domains), ip_list: join('\n', ips)
	}))
		return { state: 'failed' };
	const mappings = {
		[id]: length(values) ? chosen : null,
		...strict_options(active, id, data.strict, data.target, node),
		doxfie_shared_rules: linked
	};
	const saved = set_options(ctx, conf, data.profile, mappings) && sync_rule_fakedns(ctx, data.profile);
	return { state: saved ? 'valid' : 'failed', id, warnings: collisions.warnings, warnings_partial: collisions.partial };
}

function list_change(ctx, active, data, allowed, shared_target) {
	if (!active || active.protocol != '_shunt' || active.type != 'Xray' || active['.name'] != data.profile ||
		data.revision != rules_revision() || length(ctx.changes(conf) ?? {}))
		return { state: 'conflict' };
	return stage_list(ctx, active, data, allowed, shared_target);
}

const device_names = 'doxfie_devices';
const mac_pattern = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;

function dhcp_devices(ctx) {
	const auto_id = 'doxfie_auto_' + ctx.get(conf, '@global[0]', 'node');
	const leasefile = ctx.get('dhcp', '@dnsmasq[0]', 'leasefile') || '/tmp/dhcp.leases';
	const list = {};
	for (let line in split(readfile(leasefile, 65536) ?? '', '\n')) {
		const fields = split(trim(line), /\s+/);
		if (length(fields) < 4 || !match(fields[0], /^[0-9]+$/) || (+fields[0] && +fields[0] <= time()))
			continue;
		const mac = lc(fields[1]);
		if (!match(mac, mac_pattern))
			continue;
		list[mac] = { mac, ip: fields[2], name: fields[3] == '*' ? fields[2] : fields[3], target: '@normal' };
	}
	ctx.foreach(conf, 'acl_rule', rule => {
		const mac = rule.doxfie_mac;
		if (rule.doxfie_owner == '1' && mac && match(mac, mac_pattern)) {
			list[mac] ??= { mac, name: mac, ip: '' };
			list[mac].target = rule.mode == '0' ? '@direct' :
				rule.node == auto_id ? '@shared' : (rule.node ?? '');
		}
	});
	// Names are metadata, independent of PassWall2 ACLs and DHCP reservations.
	const names = ctx.get_all(conf, device_names) ?? {};
	for (let key in names) {
		if (!match(key, /^mac_[0-9a-f]{12}$/) || type(names[key]) != 'string')
			continue;
		const mac = join(':', map(match(substr(key, 4), /../g), pair => pair[0]));
		list[mac] ??= { mac, name: mac, ip: '', target: '@normal' };
		list[mac].alias = names[key];
	}
	return values(list);
}

function proxy_references(ctx, ids) {
	const refs = {};
	for (let id in ids)
		refs[id] = [];
	if (!length(ids))
		return refs;

	const global = ctx.get_all(conf, '@global[0]');
	const active_nodes = [global?.node];
	const devices = {};
	for (let device in dhcp_devices(ctx))
		devices[device.mac] = device.alias || device.name;
	ctx.foreach(conf, 'acl_rule', acl => {
		if (global?.acl_enable == '1' && acl.enabled == '1' && acl.mode != '0' && acl.mode != '2')
			push(active_nodes, acl.node);
	});

	ctx.foreach(conf, null, section => {
		const sid = section['.name'];
		const kind = section['.type'];
		for (let option in section) {
			// Shunt option names are rule IDs. Other PassWall2 references use named node slots.
			const shunt = kind == 'nodes' && section.protocol == '_shunt';
			if (match(option, /^\./) || (!shunt &&
				!match(option, /(^node$|_node$|^lbss$)/)))
				continue;
			const value = section[option];
			const targets = type(value) == 'array' ? uniq(value) : [value];
			for (let target in targets) {
				if (target == sid || !refs[target])
					continue;
				const rule_id = shunt ? replace(option, /(_dof_proxy|_proxy_tag)$/, '') : null;
				const rule = rule_id ? ctx.get_all(conf, rule_id) : null;
				if (option != rule_id && match(option, /_dof_proxy$/) && section[rule_id] == target)
					continue;
				let label = (section.remarks || sid) + ' · ' + option;
				let active = index(active_nodes, sid) >= 0;
				if (kind == 'acl_rule') {
					label = 'Устройства · ' + (devices[section.doxfie_mac] || section.remarks || sid);
					active = global?.acl_enable == '1' && section.enabled == '1' && section.mode != '0' && section.mode != '2';
				} else if (rule?.['.type'] == 'shunt_rules') {
					const category = list_rule(rule) ? 'Свой список' :
						rule.doxfie_owner == '1' ? 'Сайты и сервисы' : 'Правило';
					label = category + ' · ' + (rule.remarks || rule_id);
					if (sid != global?.node)
						label += ' · ' + (section.remarks || sid);
					active = active && section.shunt_group == rule.group && !match(option, /_dof_proxy$/);
				} else if (kind == 'global' && option == 'node') {
					label = 'Общий узел PassWall2';
					active = true;
				}
				push(refs[target], { label, active: !!active });
			}
		}
	});
	return refs;
}

function delete_proxy(ctx, data) {
	if (length(ctx.changes(conf) ?? {}) || !proxy_node(ctx, data))
		return { state: 'conflict' };
	const references = proxy_references(ctx, [data.id])[data.id];
	if (length(references))
		return { state: 'proxy_in_use', references };
	return { state: ctx.delete(conf, data.id) && store.commit(ctx, conf) ? 'done' : 'failed' };
}

function build_info() {
	const result = {};
	const proc = popen('apk list --installed luci-app-doxfie luci-app-passwall2 xray-core 2>/dev/null', 'r');
	if (!proc)
		return result;
	const packages = { 'luci-app-doxfie': 'doxfie', 'luci-app-passwall2': 'passwall', 'xray-core': 'xray' };
	for (let line in split(proc.read('all') ?? '', '\n')) {
		const m = match(line, /^(luci-app-doxfie|luci-app-passwall2|xray-core)-([^ ]+)/);
		if (m)
			result[packages[m[1]]] = m[2];
	}
	proc.close();
	return result;
}

// Capture the versions before cron can start, even when upgrading from an older UI.
const panel_update = '/tmp/doxfie-release/panel-update';

function remember_panel_update(version) {
	// During post-upgrade apk may still report the old panel. Verify the target on read.
	if (version)
		writefile(panel_update, sprintf('%J', { versions: { ...build_info(), doxfie: version }, at: time() }));
	else
		unlink(panel_update);
}

function recent_panel_update(version) {
	try {
		const update = json(readfile(panel_update, 1024));
		const age = time() - update.at;
		if (version && update.versions.doxfie == version && age >= 0 && age < 900)
			return update;
	} catch {}
	return null;
}

// A panel release pins Xray and PassWall2. Each release gets one automatic attempt.
function components(installed) {
	if (!access('/usr/share/doxfie/components.lock'))
		return { state: 'done' };
	const job = state();
	if (job.state == 'running' && job.action == 'components_update')
		return { state: 'running' };
	let status;
	try {
		status = json(readfile('/etc/doxfie-components/status', 4096));
	} catch {}
	// After a failed rollback wait for a reboot or the button instead of stopping the VPN again.
	if (type(status) != 'object' || status.release != (installed ?? build_info().doxfie) ||
		(status.state == 'done' && access('/etc/doxfie-components/state')))
		return { state: 'pending' };
	return { state: status.state == 'done' ? 'done' : 'failed', message: status.message || null };
}

function compare_release_versions(left, right) {
	const a = split(left, /[.-]r?/);
	const b = split(right, /[.-]r?/);
	for (let i = 0; i < length(a); i++) {
		const difference = int(a[i]) - int(b[i]);
		if (difference)
			return difference;
	}
	return 0;
}

function release_info(installed) {
	try {
		const r = json(readfile('/tmp/doxfie-release/available', 32768));
		const version = /^[0-9]+\.[0-9]+\.[0-9]+-r[0-9]+$/;
		if (type(r.changes) != 'array' || !match(r.version ?? '', version) || !match(installed ?? '', version))
			return null;
		const proc = popen('apk version -t ' + r.version + ' ' + installed, 'r');
		if (!proc)
			return null;
		const newer = trim(proc.read('all') ?? '') == '>';
		proc.close();
		if (!newer)
			return null;
		const history = [];
		const seen = {};
		for (let entry in type(r.history) == 'array' ? r.history : []) {
			const candidate = entry?.version;
			if (type(candidate) != 'string' || !match(candidate, version) || seen[candidate] ||
				type(entry.changes) != 'array' || compare_release_versions(candidate, installed) <= 0 ||
				compare_release_versions(candidate, r.version) >= 0)
				continue;
			const changes = filter(entry.changes, s => type(s) == 'string');
			if (!length(changes))
				continue;
			seen[candidate] = true;
			push(history, { version: candidate, changes });
		}
		return { version: r.version, changes: filter(r.changes, s => type(s) == 'string'),
			history: sort(history, (a, b) => compare_release_versions(b.version, a.version)) };
	} catch {}
	return null;
}

function previous_release(installed) {
	if (!match(installed ?? '', /^[0-9]+\.[0-9]+\.[0-9]+-r[0-9]+$/))
		return null;
	const proc = popen('/usr/libexec/doxfie-release previous ' + installed, 'r');
	if (!proc)
		return null;
	const version = trim(proc.read(64) ?? '');
	proc.close();
	return version || null;
}

function details(ctx, active, shunt, has_subscription) {
	const rules = {};
	for (let rule in shunt?.rules ?? [])
		rules[rule.id] = rule;
	const subscription = subscription_info(ctx);
	const versions = build_info();
	const setup_checking = subscription.managed && active?.doxfie_setup == 'checking';
	const setup = !has_subscription || setup_checking || (subscription.managed && active?.doxfie_setup == 'pending');
	return {
		setup, setup_checking,
		service_checks: map(service_checks, item => ({ id: item.id, label: item.label })),
		subscription,
		auto_updates: updates.entries(ctx, subscription),
		router_clock: updates.router_clock(ctx, setup && subscription.managed),
		presets: preset_rows(ctx, active, rules),
		lists: custom_lists(ctx, active, rules),
		lists_revision: rules_revision(),
		devices: dhcp_devices(ctx),
		dns: dns.details(ctx),
		versions,
		components: components(versions.doxfie),
		panel_update: recent_panel_update(versions.doxfie),
		update: release_info(versions.doxfie),
		previous: previous_release(versions.doxfie),
		check_due: time() - (stat('/tmp/doxfie-release/checked')?.mtime ?? 0) >= 21600,
		zapret_installed: access('/etc/init.d/zapret'),
		zapret_page: access('/usr/share/luci/menu.d/luci-app-zapret-manager.json') ? 'zapret-manager' :
			access('/usr/share/luci/menu.d/luci-app-zapret.json') ? 'zapret' : null,
		zapret_excluded: index(split(readfile('/opt/zapret/ipset/zapret-hosts-user-exclude.txt', 65536) ?? '', '\n'), 'doxfie.top') >= 0 &&
			index(split(readfile('/opt/zapret/ipset/zapret-hosts-user-exclude.txt', 65536) ?? '', '\n'), 'doxfie.net') >= 0,
		guard: guard.view(ctx, active_profile),
		strict: index(ctx.get('dhcp', 'doxfie_leak', 'name') ?? [], 'doxfie_dynamic_4') >= 0 && access('/etc/nftables.d/30-doxfie-leak.nft')
	};
}

function update_preset_rule(ctx, section, preset, group) {
	const old = ctx.get_all(conf, section);
	if (old && (old['.type'] != 'shunt_rules' || old.doxfie_owner != '1'))
		return false;
	return (old || ctx.set(conf, section, 'shunt_rules')) && set_options(ctx, conf, section, {
		doxfie_owner: '1', group, remarks: preset.name,
		domain_list: join('\n', preset.domains), ip_list: join('\n', preset.ips ?? [])
	});
}

// Keep the route (including a previous block) when retiring ChatGPT protection.
function retire_openai_protection(ctx) {
	const profiles = [];
	ctx.foreach(conf, 'nodes', node => {
		if (node.dx_openai_dof_strict == '1')
			push(profiles, node);
	});
	for (let node in profiles)
		if (!set_options(ctx, conf, node['.name'], strict_options(node, 'dx_openai', false, null, null)))
			return false;
	return true;
}

function reconcile_catalog(ctx, previous, next) {
	if (!retire_openai_protection(ctx))
		return false;
	const ids = map(next.presets, item => item.id);
	for (let preset in previous?.presets ?? []) {
		if (preset.id == 'other' || index(ids, preset.id) >= 0)
			continue;
		const id = 'dx_' + preset.id;
		if (ctx.get(conf, id, 'doxfie_owner') == '1')
			return false;
	}
	let safe = true;
	ctx.foreach(conf, 'nodes', node => {
		for (let preset in next.presets) {
			if (node['dx_' + preset.id + '_dof_strict'] == '1' && !preset.leak)
				safe = false;
		}
	});
	if (!safe)
		return false;
	if (index(ids, 'other') < 0) {
		const legacy = ctx.get_all(conf, 'dx_other');
		if (legacy?.doxfie_owner == '1' && legacy.doxfie_list != '1' &&
			!set_options(ctx, conf, 'dx_other', { doxfie_list: '1', remarks: 'Из гайда' }))
			return false;
	}
	for (let preset in next.presets) {
		const id = 'dx_' + preset.id;
		const old = ctx.get_all(conf, id);
		if (old?.doxfie_owner == '1' && old.doxfie_list != '1' &&
			!update_preset_rule(ctx, id, preset, old.group))
			return false;
	}
	return true;
}

function configured_routes(ctx, shunt, data, nodes, shared) {
	if (type(data.presets) != 'array')
		return { state: 'invalid' };

	const valid = {};
	for (let node in nodes)
		valid[node['.name']] = node;
	const profiles = presets()?.presets ?? [];
	const entries = {};
	for (let entry in data.presets) {
		if (!entry?.id || entries[entry.id])
			return { state: 'invalid' };
		entries[entry.id] = entry;
	}
	if (length(entries) != length(profiles))
		return { state: 'conflict' };

	const profile = shunt['.name'];
	const linked = {};
	for (let id in shared.linked)
		linked[id] = true;

	const requested_auto = length(filter(data.presets, entry => entry?.enabled && entry.target == '@shared'));
	const use_auto = shared.auto_id && shared.plan && (data.wizard || requested_auto);
	if (requested_auto && shared.auto_id && !shared.plan && shunt.doxfie_shared_mode == 'manual')
		return { state: 'choose_shared' };
	const migrate_manual = use_auto && shunt.doxfie_shared_mode == 'manual';
	if (use_auto) {
		if (!prepare_auto(ctx, shunt, shared.plan))
			return { state: 'shared_conflict' };
		shared.stored_target = shared.plan.id;
	}
	const mappings = {};
	const still_linked = type(shunt.doxfie_shared_rules) == 'array' ? shunt.doxfie_shared_rules : [];
	for (let p in profiles) {
		const id = 'dx_' + p.id;
		const entry = entries[p.id];
		const existing = ctx.get_all(conf, id);
		if (!entry || type(entry.enabled) != 'bool' || type(entry.strict) != 'bool')
			return { state: 'invalid' };
		if (existing && existing.doxfie_owner != '1') {
			if (entry.enabled != !!shunt[id])
				return { state: 'conflict' };
			continue;
		}
		if (entry.expected !== (shunt[id] ?? '') ||
			!!entry.expected_linked != !!linked[id] ||
			!!entry.expected_strict != (shunt[id + '_dof_strict'] == '1'))
			return { state: 'conflict' };
		if (shunt[id + '_dof_lock'] == '1' && (!entry.enabled || !entry.strict || entry.target !== shunt[id]))
			return { state: 'locked' };
		if (entry.enabled) {
			const same_direct = !entry.strict && index(['_direct', '_default'], entry.target) >= 0 &&
				shunt[id] == entry.target;
			const protectable = supports_strict_shared(id) || shunt[id + '_dof_strict'] == '1';
			if (entry.strict && (id == 'dx_openai' || !protectable || !p.leak))
				return { state: 'invalid' };
			if (entry.target == '@shared') {
				if (entry.strict && !supports_strict_shared(id))
					return { state: 'invalid' };
				const blocked = entry.strict && linked[id] && shunt[id] == '_blackhole';
				if (!shared.stored_target && !blocked)
					return { state: 'choose_shared' };
				mappings[id] = shared.stored_target ?? '_blackhole';
				linked[id] = true;
			} else {
				if (!valid[entry.target] && !same_direct && !(entry.strict && entry.target == '_blackhole'))
					return { state: 'invalid' };
				mappings[id] = entry.target;
				delete linked[id];
			}
		} else {
			mappings[id] = null;
			mappings[id + '_fakedns'] = null;
			delete linked[id];
		}
		const options = strict_options(shunt, id, entry.enabled && entry.strict, entry.target, valid[entry.target]);
		for (let key in options)
			mappings[key] = options[key];
	}

	for (let p in profiles) {
		const id = 'dx_' + p.id;
		if (mappings[id] && (!update_preset_rule(ctx, id, p, shunt.shunt_group) ||
			(mappings[id + '_dof_strict'] && !ctx.reorder(conf, id, 0))))
			return { state: 'failed' };
		if (p.id == 'github' && entries[p.id].enabled === false &&
			ctx.get(conf, id, 'doxfie_owner') == '1') {
			let used_elsewhere = false;
			ctx.foreach(conf, 'nodes', node => {
				if (node['.name'] != profile && node.protocol == '_shunt' && node[id])
					used_elsewhere = true;
			});
			if (!used_elsewhere && !ctx.delete(conf, id))
				return { state: 'failed' };
		}
	}

	// Keep explicit membership in the same PassWall2 commit as the rule targets.
	for (let id in still_linked) {
		if (index(id, 'dx_') != 0 && index(shared.linked, id) >= 0)
			linked[id] = true;
	}
	if (migrate_manual) {
		for (let id in keys(linked)) {
			if (mappings[id] != shared.auto_id)
				delete linked[id];
		}
	}
	mappings.doxfie_shared_rules = keys(linked);
	if (data.wizard)
		mappings.doxfie_setup = 'checking';
	if (!set_options(ctx, conf, profile, mappings) || !sync_rule_fakedns(ctx, profile))
		return { state: 'failed' };
	if (data.wizard && !set_options(ctx, conf, '@global[0]', { enabled: '1', client_proxy: '1', localhost_proxy: '1' }))
		return { state: 'failed' };
	return { state: 'valid' };
}

function device_route(ctx, active, data, known) {
	const mac = data.mac;
	if (type(mac) != 'string' || !match(mac, mac_pattern) ||
		type(data.target) != 'string' || !length(data.target) || length(data.target) > 80)
		return { state: 'invalid' };
	const entry = known ?? filter(dhcp_devices(ctx), device => device.mac == mac)[0];
	if (!entry || data.expected !== entry.target || data.profile != active['.name'])
		return { state: 'conflict' };
	const id = 'dx_mac_' + replace(mac, /:/g, '');
	const old = ctx.get_all(conf, id);
	if (old && (old['.type'] != 'acl_rule' || old.doxfie_owner != '1' || old.doxfie_mac != mac))
		return { state: 'conflict' };
	if (data.target == '@normal')
		return { state: !old || ctx.delete(conf, id) ? 'valid' : 'failed' };

	// A per-device node starts another Xray and dnsmasq in PassWall2.
	if (data.target != '@direct')
		return { state: 'invalid', message: 'Выбор сервера для устройства временно отключен. Выбери «По общим правилам» или «Все напрямую»' };
	if ((!old && !ctx.set(conf, id, 'acl_rule')) ||
		!set_options(ctx, conf, id, {
			enabled: '1', remarks: 'Doxfie ' + mac, sources: [mac],
			mode: '0', node: null,
			doxfie_owner: '1', doxfie_mac: mac
		}) || !ctx.set(conf, '@global[0]', 'acl_enable', '1'))
		return { state: 'failed' };
	return { state: 'valid' };
}

function device_changes(ctx, active, data) {
	if (type(data.changes) != 'array' || !length(data.changes) || length(data.changes) > 512)
		return { state: 'invalid' };
	const entries = {};
	for (let device in dhcp_devices(ctx))
		entries[device.mac] = device;
	let routes = false;
	for (let item in data.changes) {
		if (type(item) != 'object' || type(item.mac) != 'string' || !match(item.mac, mac_pattern) ||
			type(item.alias) != 'string' || length(item.alias) > 160 || match(item.alias, /[[:cntrl:]]/))
			return { state: 'invalid' };
		const entry = entries[item.mac];
		if (!entry || item.expected !== entry.target || item.expectedAlias !== (entry.alias ?? '') ||
			data.profile != active['.name'])
			return { state: 'conflict' };
		delete entries[item.mac];
		if (item.target !== entry.target) {
			const result = device_route(ctx, active, { ...item, profile: data.profile }, entry);
			if (result.state != 'valid')
				return result;
			routes = true;
		}
		const alias = trim(item.alias);
		if (alias != (entry.alias ?? '')) {
			const section = ctx.get(conf, device_names);
			if (section && section != device_names)
				return { state: 'conflict' };
			if ((!section && !ctx.set(conf, device_names, device_names)) ||
				!set_options(ctx, conf, device_names, { ['mac_' + replace(item.mac, /:/g, '')]: alias }))
				return { state: 'failed' };
		}
	}
	return { state: 'valid', routes };
}

function valid_list(data) {
	if (type(data) != 'object')
		return false;
	if (type(data.id) != 'string' || (data.id != '' && !match(data.id, /^dx_(custom|other|list_[a-z0-9_]{1,32})$/)) ||
		type(data.remove) != 'bool' || (data.accept_overlap != null && type(data.accept_overlap) != 'bool') ||
		(data.accept_restart != null && type(data.accept_restart) != 'bool') ||
		type(data.name) != 'string' || length(data.name) > 160 ||
		type(data.target) != 'string' || length(data.target) > 80 || type(data.strict) != 'bool' ||
		type(data.entries) != 'array' || length(data.entries) > 500 ||
		length(filter(data.entries, value => type(value) != 'string' || length(value) > 260)))
		return false;
	return true;
}

// Work on one clean cursor. Only the worker commits, after every change validates.
function sites_change(ctx, data) {
	const active = active_profile(ctx);
	if (!active || active.protocol != '_shunt' || active.type != 'Xray' || active['.name'] != data.profile ||
		!data.lists_revision || data.lists_revision != rules_revision() || length(ctx.changes(conf) ?? {}))
		return { state: 'conflict' };
	const targets = route_nodes(ctx);
	const nodes = [...targets.nodes, ...targets.proxies];
	if (data.presets != null) {
		const rules = configured_routes(ctx, active, { presets: data.presets }, nodes, data.shared);
		if (rules.state != 'valid')
			return rules;
	}
	const seen = {}, pending = [], results = [], warnings = [];
	for (let item in data.lists) {
		if (!valid_list(item) || (item.id && seen[item.id]) || item.revision != data.lists_revision)
			return { state: 'conflict' };
		seen[item.id] = true;
		const allowed = item.target == '@shared' ? !!data.shared.plan :
			!!length(filter(nodes, node => node['.name'] == item.target));
		const result = stage_list(ctx, active_profile(ctx), {
			...item, profile: data.profile, auto: true
		}, allowed, data.shared.plan?.id, pending);
		if (result.state != 'valid')
			return result;
	}
	const final_profile = active_profile(ctx);
	for (let item in pending) {
		const check = overlaps(ctx, final_profile, item.id, item.added);
		if (length(check.warnings) || check.partial)
			push(results, { id: item.id, warnings: check.warnings, warnings_partial: check.partial });
		for (let warning in check.warnings)
			if (length(warnings) < 20)
				push(warnings, warning);
	}
	if (data.lists_revision != rules_revision() || length(cursor().changes(conf) ?? {}))
		return { state: 'conflict' };
	if (length(warnings) && !data.accept_overlap)
		return { state: 'list_overlap', warnings };
	return { state: 'valid', results };
}

function action(name, data, ctx, active, nodes, shared) {
	if (type(data) != 'object')
		return { state: 'invalid' };
	if (name == 'updates_save')
		return launch(name, { items: data.items });
	if (name == 'geo_lookup') {
		if (type(data.value) != 'string' || length(data.value) > 260 ||
			type(data.offset) != 'int' || data.offset < 0 || data.offset > 250000 ||
			type(data.search) != 'string' || length(data.search) > 160 || match(data.search, /[[:cntrl:]]/))
			return { state: 'invalid' };
		return launch(name, { value: data.value, offset: data.offset, search: data.search });
	}
	if (name == 'list_check') {
		if (type(data.id) != 'string' || type(data.profile) != 'string' || type(data.entries) != 'array' ||
			!length(data.entries) || length(data.entries) > 500 ||
			length(filter(data.entries, value => type(value) != 'string' || length(value) > 260)))
			return { state: 'invalid' };
		return launch(name, { id: data.id, profile: data.profile, entries: data.entries });
	}
	if (name == 'list_save') {
		const revision = rules_revision();
		if (!active || active['.name'] != data.profile || !shared || !revision || data.revision != revision)
			return { state: 'conflict' };
		if (!valid_list(data))
			return { state: 'invalid' };
		const allowed = data.target == '@shared' ? !!shared.plan :
			!!length(filter(nodes, node => node['.name'] == data.target));
		return launch(name, { id: data.id, profile: data.profile, revision: data.revision,
			remove: data.remove, accept_overlap: data.accept_overlap == true, accept_restart: data.accept_restart == true,
			name: data.name, target: data.target, strict: data.strict, entries: data.entries,
			allowed, auto: true, shared_target: shared.plan?.id });
	}
	if (name == 'panel_update' || name == 'panel_rollback') {
		if (!match(data.version ?? '', /^[0-9]+\.[0-9]+\.[0-9]+-r[0-9]+$/))
			return { state: 'invalid' };
		return launch(name, { version: data.version });
	}
	if (name == 'proxy_test' || name == 'proxy_delete')
		return proxy_node(ctx, data) ? launch(name, { id: data.id, revision: data.revision }) : { state: 'conflict' };
	if (name == 'proxy_save' || name == 'proxy_preview') {
		if (type(data.id) != 'string' || length(data.id) > 64 || type(data.name) != 'string' || length(data.name) > 160 ||
			type(data.host) != 'string' || length(data.host) > 255 || type(data.port) != 'int' ||
			type(data.revision) != 'string' || length(data.revision) > 1024 ||
			index(['http', 'https', 'socks5'], data.kind ?? 'http') < 0 ||
			(data.sni != null && (type(data.sni) != 'string' || length(data.sni) > 253)) ||
			(data.offer_override != null && type(data.offer_override) != 'bool') ||
			(data.override_destination != null && type(data.override_destination) != 'bool') ||
			index(['keep', 'none', 'set'], data.auth) < 0 ||
			(data.auth == 'set' && (!data.username || !valid_proxy_auth(data.username, data.password, data.kind))))
			return { state: 'invalid' };
		return launch(name, { id: data.id, revision: data.revision, name: data.name, host: data.host,
			port: data.port, kind: data.kind, sni: data.sni, auth: data.auth,
			offer_override: data.offer_override, override_destination: data.override_destination,
			...(data.auth == 'set' ? { username: data.username, password: data.password } : {}) });
	}
	if (name == 'dns_change') {
		if (type(data.id) != 'string' || (data.id != 'previous' && !length(filter(dns.providers, p => p.id == data.id))) ||
			type(data.revision) != 'string' || length(data.revision) != 192)
			return { state: 'invalid' };
		return launch(name, { id: data.id, revision: data.revision, include_tax: data.include_tax === true });
	}
	if (name == 'guard_set')
		return launch(name, { enabled: data.enabled, profile: data.profile });
	if (name == 'xray_settings')
		return launch(name, { enabled: data.enabled, expected: data.expected });
	if (name == 'subscription_preview') {
		if (type(data.url) != 'string' || length(data.url) > 400 ||
			!match(data.url, /^https:\/\/sub\.doxfie\.top\/[A-Za-z0-9_-][A-Za-z0-9_\/-]*$/))
			return { state: 'invalid_url' };
		return launch(name, { url: data.url });
	}
	if (index(['subscription_save', 'subscription_refresh', 'checks', 'dns_check', 'geo', 'panel_check', 'panel_cached', 'zapret_install', 'components_update',
		'restart', 'telegram_test', 'telegram_disconnect', 'backup', 'restore', 'reset', 'presets_sync', 'leak_check'], name) >= 0)
		return launch(name, name == 'restore' ? { backup: data.backup } :
			name == 'subscription_save' ? { receipt: data.receipt } : {});
	if (!active || length(ctx.changes(conf) ?? {}) ||
		(data.profile && data.profile != active['.name']) || state().state == 'running')
		return { state: 'conflict' };

	if (name == 'wizard_finish') {
		if (active.doxfie_setup != 'checking' || !subscription_info(ctx).managed)
			return { state: 'conflict' };
		return { state: ctx.set(conf, active['.name'], 'doxfie_setup', '1') && store.commit(ctx, conf) ? 'done' : 'failed' };
	}

	if (name == 'preset_lock')
		return active.protocol == '_shunt' && active.type == 'Xray' ? preset_lock(ctx, active, data) : { state: 'invalid' };

	let result;
	if (name == 'vpn') {
		if (type(data.enabled) != 'bool' || type(data.expected) != 'bool' ||
			(ctx.get(conf, '@global[0]', 'enabled') == '1') != data.expected)
			return { state: 'conflict' };
		result = { state: ctx.set(conf, '@global[0]', 'enabled', data.enabled ? '1' : '0') ? 'valid' : 'failed' };
	} else if (active.protocol != '_shunt' || active.type != 'Xray' || !shared || data.revision != shared.revision) {
		return { state: 'conflict' };
	} else if (name == 'sites_save') {
		if (data.profile != active['.name'] || !data.lists_revision || data.lists_revision != rules_revision())
			return { state: 'conflict' };
		if (type(data.lists) != 'array' || !length(data.lists) ||
			length(filter(data.lists, item => !valid_list(item))) ||
			(data.presets != null && type(data.presets) != 'array'))
			return { state: 'invalid' };
		return launch(name, { profile: data.profile, shared, presets: data.presets,
			lists: data.lists, lists_revision: data.lists_revision,
			accept_overlap: data.accept_overlap === true, accept_restart: data.accept_restart === true });
	} else if (name == 'rules') {
		result = configured_routes(ctx, active, data, nodes, shared);
	} else if (name == 'devices_save') {
		result = device_changes(ctx, active, data);
		if (result.state != 'valid') {
			ctx.revert(conf);
			return result;
		}
		if (!result.routes)
			return { state: store.commit(ctx, conf) ? 'done' : 'failed' };
	} else {
		return { state: 'invalid' };
	}
	if (result.state != 'valid')
		return result;
	return commit_apply(ctx, name);
}

function plain_log(contents) {
	return replace(contents, /\x1b\[[0-?]*[ -\/]*[@-~]/g, '');
}

function logs(only_errors) {
	const proc = popen("tail -n 150 /tmp/log/passwall2.log 2>/dev/null; " +
		"tail -n 50 /tmp/doxfie-maintenance.log 2>/dev/null; " +
		"tail -n 30 /tmp/zapret-manager-luci/install_zapret.log 2>/dev/null | sed '/^__DONE__ /d'; " +
		"logread -e ' doxfie-\\(support\\|guard\\):' 2>/dev/null | tail -n 25", 'r');
	if (!proc)
		return [];
	const lines = split(plain_log(proc.read(65536) ?? ''), '\n');
	proc.close();
	const secrets = [];
	cursor().foreach(conf, 'nodes', node => {
		if (is_personal_proxy(node))
			push(secrets, ...filter([node.username, node.password], value => !!value));
	});
	return map(filter(lines, line => line && (!only_errors || match(line, /(error|failed|ошиб|не удалось|warn)/i))),
		line => {
			for (let secret in secrets)
				line = replace(line, secret, () => '…');
			return replace(line, /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^\s"']+/g, '$1…');
		});
}

export { remember_panel_update, components, hostname, catalog, presets, state, finish, subscription_info, subscription_link, details, update_preset_rule, action, logs, plain_log, launch, configured_routes, preset_lock, claude_protection, rules_revision };
export { is_personal_proxy, proxy_public, proxy_host, proxy_kind, proxy_sni, proxy_node, proxy_references,
	valid_proxy_auth, proxy_draft, save_proxy, delete_proxy, configure_xray };

export { list_rule, list_check, list_change, sites_change, rule_entries, reconcile_catalog, fakedns_options, sync_rule_fakedns, sync_profile_fakedns };
export { device_route, dhcp_devices, auto_plan, prepare_auto, auto_used_elsewhere, migrate_auto };
export { active_profile, route_nodes, is_server, auto_group, auto_peer, renewed_server, service_checks };
export { supports_strict_shared, retire_openai_protection, passwall_snapshot, restore_passwall, commit_apply };
