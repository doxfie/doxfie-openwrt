'use strict';

import { readfile, open, rename, popen, unlink, glob, access } from 'fs';
import { cursor } from 'uci';
import * as net from 'socket';

const pkg = 'https-dns-proxy';
const journal = '/etc/doxfie-dns.json';
const pending = '/etc/doxfie-dns.pending';
const dir = '/tmp/doxfie-job/';
const acl = '/tmp/etc/passwall2/acl/';
const main = '127.0.0.1#5053', local = '127.0.0.53#53', tax = '127.0.0.1#5055';
const backup = '127.0.0.1#5054';
const providers = [
	{ id: 'cf', name: 'Cloudflare', ip: '1.1.1.1' },
	{ id: 'google', name: 'Google', ip: '8.8.8.8' },
	{ id: 'quad9', name: 'Quad9', ip: '9.9.9.9' },
	{ id: 'adguard', name: 'AdGuard', ip: '94.140.14.14' },
	{ id: 'yandex', name: 'Яндекс', ip: '77.88.8.8' }
];

function url(p) { return 'https://' + p.ip + '/dns-query'; }
function provider(value) {
	if (value == 'https://cloudflare-dns.com/dns-query') return 'cf';
	if (value == 'https://dns.google/dns-query') return 'google';
	for (let p in providers)
		if (url(p) == value) return p.id;
	return null;
}

function read(path) {
	try { return json(readfile(path)); } catch { return null; }
}

function write_private(path, text) {
	const f = open(path, 'w', 0600);
	if (!f) return false;
	const ok = f.write(text) == length(text);
	f.close();
	return ok && readfile(path) == text;
}

function save(path, data) {
	const text = sprintf('%J', data);
	return write_private(path + '.new', text) &&
		rename(path + '.new', path) && system('sync') == 0;
}

function run(cmd) {
	const f = popen(cmd, 'r');
	if (!f) return '';
	const out = f.read('all') ?? '';
	f.close();
	return out;
}

function revision() {
	const hashes = run('sha256sum /etc/config/https-dns-proxy /etc/config/dhcp /etc/config/passwall2 2>/dev/null');
	const parts = split(trim(hashes), '\n');
	return length(parts) == 3 ? join('', map(parts, s => substr(s, 0, 64))) : null;
}

// Identify listeners by address and role, never by UCI section order.
function layout(ctx) {
	const urls = {}, sections = {};
	const force = ctx.get(pkg, 'config', 'force_dns');
	const update = ctx.get(pkg, 'config', 'dnsmasq_config_update');
	const forced = force === '1' && update === '*';
	let safe = (forced || (force === '0' && update === '0')) &&
		ctx.get(pkg, 'config', 'notrack_dns') == '1' &&
		!ctx.get(pkg, 'config', 'proxy_server') &&
		!ctx.get(pkg, 'config', 'ca_certs_file') &&
		index(['', 'auto'], ctx.get('passwall2', '@global[0]', 'direct_dns_protocol') ?? '') >= 0;
	ctx.foreach(pkg, pkg, item => {
		const key = item.listen_addr + '#' + item.listen_port;
		if (sections[key] || index([main, local, backup, tax], key) < 0 ||
			item.enabled == '0' || item.proxy_server || item.ca_certs_file || !provider(item.resolver_url))
			safe = false;
		sections[key] = item['.name'];
		urls[key] = item.resolver_url;
	});
	const dhcp = ctx.get_all('dhcp', '@dnsmasq[0]');
	const servers = dhcp?.server ?? [];
	// With '*' the init script updates every dnsmasq instance and can insert
	// canary domains on reload. Only accept an already provisioned single instance.
	if (forced && (ctx.get('dhcp', '@dnsmasq[1]') || dhcp?.noresolv != '1' ||
		!dhcp?.doh_backup_noresolv || !dhcp?.doh_backup_server ||
		(ctx.get(pkg, 'config', 'canary_domains_icloud') != '0' &&
			(index(servers, '/mask.icloud.com/') < 0 || index(servers, '/mask-h2.icloud.com/') < 0)) ||
		(ctx.get(pkg, 'config', 'canary_domains_mozilla') != '0' && index(servers, '/use-application-dns.net/') < 0)))
		safe = false;
	const expected = [main, backup, local, tax];
	if (type(servers) != 'array' || type(dhcp?.doh_server) != 'array' ||
		join(',', filter(servers, s => substr(s, 0, 1) != '/')) != join(',', expected) ||
		join(',', dhcp.doh_server) != join(',', expected) ||
		index(servers, '/nalog.ru/' + tax) < 0 || index(servers, '/nalog.gov.ru/' + tax) < 0 ||
		!urls[main] || urls[main] != urls[local] || !urls[tax] || !urls[backup])
		safe = false;
	for (let s in servers)
		if (substr(s, 0, 1) == '/' && index(s, '127.') >= 0 &&
			s != '/nalog.ru/' + tax && s != '/nalog.gov.ru/' + tax)
			safe = false;
	let unsaved = false;
	for (let name in [pkg, 'dhcp', 'passwall2'])
		if (length(ctx.changes(name) ?? {})) unsaved = true;
	const enabled = ctx.get('passwall2', '@global[0]', 'enabled') == '1';
	// PassWall2 26.9.9 has no acl_ in these names.
	const conf = readfile(acl + 'acl_default_dnsmasq.conf') ?? readfile(acl + 'default_dnsmasq.conf') ?? '';
	const port = match('\n' + conf, /\nport=([0-9]+)\n/)?.[1];
	const direct = readfile(acl + 'dns_acl_default_direct.conf') ?? readfile(acl + 'dns_default_direct.conf') ?? '';
	const upstreams = filter(split(direct, '\n'), s => index(s, 'server=') == 0);
	const path = !enabled || (port && int(port) > 0 && int(port) <= 65535 &&
		length(upstreams) == 1 && upstreams[0] == 'server=' + main);
	return { urls, sections, safe: safe && !unsaved, unsaved, path, port: enabled ? int(port) : 53, enabled };
}

// The undo record stays valid after unrelated PassWall2 edits. For applying a
// new change, still require a fresh revision of all three configs.
function same_dns(left, right) {
	return left && right && substr(left, 0, 64) == substr(right, 0, 64);
}

function details(ctx) {
	const l = layout(ctx);
	const version = revision();
	const prev = read(journal);
	const reason = access(pending) ? 'recovery' : l.unsaved ? 'unsaved' :
		!l.safe || !version ? 'config' : !l.path ? 'path' : null;
	return {
		providers, revision: version, reason,
		current: l.safe ? provider(l.urls[main]) : null,
		legacy: l.urls[main] == 'https://cloudflare-dns.com/dns-query',
		previous: !reason && same_dns(prev?.revision, version) ? provider(prev.before?.[main]) : null
	};
}

function question(name) {
	let q = '\x00\x00\x01\x00\x00\x01\x00\x00\x00\x00\x00\x00';
	for (let label in split(name, '.')) q += chr(length(label)) + label;
	return q + '\x00\x00\x01\x00\x01';
}

function word(s, i) { return ord(s, i) * 256 + ord(s, i + 1); }

// Check the echoed question and walk compressed resource records with bounds checks.
function valid(body, query, negative) {
	if (!body || length(body) < length(query) || word(body, 0) != word(query, 0) ||
		(word(body, 2) & 0xfa00) != 0x8000 || word(body, 4) != 1 ||
		substr(body, 12, length(query) - 12) != substr(query, 12)) return false;
	const code = word(body, 2) & 15;
	const count = word(body, 6);
	if (negative) return (code == 0 || code == 3) && count == 0;
	if (code != 0) return false;
	let i = length(query);
	for (let n = 0; n < count && i < length(body); n++) {
		while (i < length(body)) {
			const size = ord(body, i++);
			if (!size) break;
			if ((size & 192) == 192) { i++; break; }
			if (size > 63) return false;
			i += size;
		}
		if (i + 10 > length(body)) return false;
		const size = word(body, i + 8);
		if (i + 10 + size > length(body)) return false;
		if (word(body, i) == 1 && word(body, i + 2) == 1 && size == 4 &&
			ord(body, i + 10) != 0 && ord(body, i + 10) != 127 &&
			!(ord(body, i + 10) == 198 && (ord(body, i + 11) & 254) == 18)) return true;
		i += 10 + size;
	}
	return false;
}

function probe(list, name) {
	const result = {};
	const query = question(name);
	const encoded = replace(replace(replace(b64enc(query), /\+/g, '-'), /\//g, '_'), /=+$/, '');
	// Without a pid file start-stop-daemon refuses to start while any other curl runs. This file never exists.
	let cmd = 'start-stop-daemon -S -p /var/run/doxfie-dns-probe.none -c 0:9912 -x /usr/bin/curl -- -q -s -Z --max-time 4 --max-filesize 4096 ' +
		'-H "Accept: application/dns-message" -w "%{urlnum} %{response_code} %{time_total} %{exitcode} %{content_type}\\n"';
	for (let p in list) {
		result[p.id] = { state: 'failed' };
		cmd += ' -o ' + dir + p.id + ' ' + url(p) + '?dns=' + encoded;
	}
	const lines = run(cmd);
	for (let line in split(lines, '\n')) {
		const fields = split(line, ' ');
		if (length(fields) < 4) continue;
		const p = list[int(fields[0])];
		if (!p) continue;
		if (fields[3] == '0' && fields[1] == '200' && fields[4] == 'application/dns-message' &&
			valid(readfile(dir + p.id), query, false))
			result[p.id] = { state: 'ok', ms: int(+fields[2] * 1000 + 0.5) };
		else
			result[p.id] = { state: fields[3] == '28' ? 'timeout' : 'error' };
	}
	for (let p in list) unlink(dir + p.id);
	return result;
}

function local_query(port, name, negative, addr) {
	const sock = net.create(net.AF_INET, net.SOCK_DGRAM);
	if (!sock) return false;
	const q = question(name);
	let ok = false;
	if (sock.connect({ address: addr ?? '127.0.0.1', port }) && sock.send(q) == length(q) &&
		(net.poll(1500, [sock, net.POLLIN])?.[0]?.[1] & net.POLLIN))
		ok = valid(sock.recv(4096), q, negative);
	sock.close();
	return ok;
}

// Stage only exact resolver_url lines from recognized sections. Preserve unrelated
// options, comments and ordering. Never commit another LuCI session's UCI deltas.
function stage(l, target) {
	const path = '/etc/config/https-dns-proxy';
	const next = '/etc/.doxfie-dns-next';
	const lines = split(readfile(path) ?? '', '\n');
	const expected = [];
	for (let s in l.sections) push(expected, s);
	let n = 0;
	for (let i = 0; i < length(lines); i++) {
		const m = match(lines[i], /^([ \t]*option[ \t]+resolver_url[ \t]+')([^']+)('[ \t]*)$/);
		if (!m) continue;
		const key = expected[n++];
		if (!key || m[2] != l.urls[key] || !provider(target[key])) return null;
		lines[i] = m[1] + target[key] + m[3];
	}
	if (n != length(expected)) return null;
	const text = join('\n', lines);
	if (!write_private(next, text)) return null;
	return match(run('sha256sum /etc/.doxfie-dns-next'), /^[0-9a-f]{64}/)?.[0];
}

function install(expected, hash) {
	if (!layout(cursor()).safe || revision() != expected ||
		index(run('sha256sum /etc/.doxfie-dns-next'), hash) != 0) return false;
	return rename('/etc/.doxfie-dns-next', '/etc/config/https-dns-proxy') &&
		system('sync') == 0;
}

function active(urls) {
	const live = {};
	for (let path in glob('/proc/[0-9]*/cmdline')) {
		const args = split(readfile(path) ?? '', '\x00');
		if (args[0] != '/usr/sbin/https-dns-proxy') continue;
		const addr = index(args, '-a');
		const key = (addr < 0 ? '127.0.0.1' : args[addr+1]) + '#' + args[index(args, '-p')+1];
		if (live[key]) return false;
		live[key] = args[index(args, '-r')+1];
	}
	for (let k in urls)
		if (live[k] != urls[k]) return false;
	return true;
}

function restart(urls) {
	if (system('umask 022; timeout 8 /etc/init.d/https-dns-proxy restart >/dev/null 2>&1') != 0) return false;
	for (let i = 0; i < 30; i++) {
		if (active(urls)) return true;
		sleep(250);
	}
	return false;
}

function verify(l, check_tax) {
	if (!l.path) return false;
	for (let i = 0; i < 3; i++) {
		// Avoid caching a real address in the PassWall2 direct nft set.
		const name = 'dx' + time() + i + '.example.com';
		if (local_query(5053, 'example.com', false) &&
			local_query(53, 'example.com', false, '127.0.0.53') &&
			(!check_tax || local_query(5055, 'lknpd.nalog.ru', false)) &&
			local_query(l.port, name, true)) return true;
	}
	return false;
}

function clear_pending() {
	return unlink(pending) && system('sync') == 0;
}

function recover(boot) {
	const tx = read(pending);
	if (!tx) return { state: 'dns_recovery_failed' };
	// At boot https-dns-proxy rebuilds dhcp after our scheduler has started.
	// Wait for it to finish without touching its UCI changes or racing procd.
	if (boot) {
		for (let i = 0; i < 30; i++) {
			const snapshot = layout(cursor());
			if (snapshot.safe && active(snapshot.urls)) break;
			sleep(1000);
		}
	}
	const now = revision();
	const l = layout(cursor());
	if (!l.safe || !now || (boot && !active(l.urls))) return { state: 'conflict' };
	if (!same_dns(now, tx.old)) {
		if (!same_dns(now, tx.revision)) return { state: 'conflict' };
		const hash = stage(l, tx.before);
		if (!hash || hash != substr(tx.old, 0, 64) || !install(now, hash))
			return { state: 'dns_recovery_failed' };
	}
	if (!active(tx.before) && !restart(tx.before)) return { state: 'dns_recovery_failed' };
	if (!same_dns(revision(), tx.old) || !clear_pending()) return { state: 'dns_recovery_failed' };
	return { state: verify(layout(cursor()), false) ? 'dns_restored' : 'dns_restored_offline' };
}

function change(data, progress) {
	if (access(pending)) return { state: 'conflict' };
	const version = revision();
	const l = layout(cursor());
	if (!version || version != data.revision || !l.safe || !l.path)
		return { state: 'conflict' };
	const prior = read(journal);
	const undo = data.id == 'previous';
	if (undo && !same_dns(prior?.revision, version)) return { state: 'conflict' };
	const id = undo ? provider(prior.before[main]) : data.id;
	const p = filter(providers, item => item.id == id)[0];
	if (!p) return { state: 'invalid' };
	progress('probe');
	if (probe([p], 'example.com')[id].state != 'ok') return { state: 'dns_unavailable' };
	const target = undo ? prior.before : { ...l.urls, [main]: url(p), [local]: url(p) };
	if (!undo && provider(l.urls[tax]) == 'google' && id != 'google' &&
		!local_query(5055, 'lknpd.nalog.ru', false) && !local_query(5055, 'lknpd.nalog.ru', false) &&
		probe([p], 'lknpd.nalog.ru')[id].state == 'ok') {
		if (!data.include_tax) return { state: 'preview', tax: true };
		target[tax] = url(p);
	}
	if (target[main] == l.urls[main] && target[tax] == l.urls[tax]) return { state: 'done' };
	progress('switch');
	if (revision() != version || !layout(cursor()).safe || !active(l.urls)) return { state: 'conflict' };
	const hash = stage(l, target);
	if (!hash) return { state: 'invalid' };
	const tx = { old: version, revision: hash + substr(version, 64), before: l.urls };
	if (!save(pending, tx)) return { state: 'failed' };
	try {
		if (!install(version, hash)) {
			if (revision() == version) clear_pending();
			return { state: 'conflict' };
		}
		if (restart(target)) {
			progress('verify');
			if (verify(layout(cursor()), target[tax] != l.urls[tax]) && revision() == tx.revision &&
				(undo ? unlink(journal) : save(journal, tx)) && clear_pending())
				return { state: 'done' };
		}
	} catch { }
	progress('restore');
	return recover();
}

export { details, change, recover, probe, providers, question, valid };
