'use strict';

import { access, readfile, rename, stat, unlink, writefile } from 'fs';
import * as net from 'socket';
import * as geo from 'doxfie.geo';
import * as settings from 'doxfie.settings';

const conf = 'passwall2';
const dir = '/tmp/doxfie-capture';
const job_file = dir + '/job';
const state_file = dir + '/state';
const time_limit = 300;
const host_limit = 500;
const device_limit = 8;
const mac_pattern = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;
const uptime = () => int(readfile('/proc/uptime') ?? '0');

function read(path) {
	try {
		const value = json(readfile(path));
		return type(value) == 'object' ? value : {};
	} catch {
		return {};
	}
}

const write = (path, value) => !!writefile(path + '.next', sprintf('%J', value)) && rename(path + '.next', path);

// The kernel passes only DNS queries of the device and packets that may belong to a TLS ClientHello.
// A browser often splits it in two, and the second part has no header: take short pushed segments
// that do not look like application data. Made by tcpdump -ddd, the address of the device is a variable:
// ether src MAC and (udp dst port 53 or (tcp dst port 443 and payload > 0 and
//   (payload[0] = 0x16 or (push and payload < 1480 and payload[0] != 0x17)))), separately for IPv4 and IPv6
function filter_program(mac) {
	const bytes = map(split(mac, ':'), part => hex(part));
	const high = bytes[0] * 256 + bytes[1];
	const low = ((bytes[2] * 256 + bytes[3]) * 256 + bytes[4]) * 256 + bytes[5];
	return [
		[32, 0, 0, 8], [21, 0, 89, low], [40, 0, 0, 6], [21, 0, 87, high], [40, 0, 0, 12], [21, 0, 24, 34525],
		[48, 0, 0, 20], [21, 0, 2, 17], [40, 0, 0, 56], [21, 80, 81, 53], [21, 0, 80, 6], [40, 0, 0, 56],
		[21, 0, 78, 443], [40, 0, 0, 18], [2, 0, 0, 2], [48, 0, 0, 66], [84, 0, 0, 240], [116, 0, 0, 2], [7, 0, 0, 6],
		[96, 0, 0, 2], [28, 0, 0, 0], [37, 0, 69, 0], [80, 0, 0, 54], [21, 66, 0, 22], [21, 66, 0, 23], [48, 0, 0, 67],
		[69, 0, 64, 8], [40, 0, 0, 18], [28, 0, 0, 0], [53, 61, 60, 1480], [21, 0, 60, 2048], [48, 0, 0, 23],
		[21, 0, 5, 17], [40, 0, 0, 20], [69, 56, 0, 8191], [177, 0, 0, 14], [72, 0, 0, 16], [21, 52, 53, 53],
		[21, 0, 52, 6], [40, 0, 0, 20], [69, 50, 0, 8191], [177, 0, 0, 14], [72, 0, 0, 16], [21, 0, 47, 443],
		[40, 0, 0, 16], [2, 0, 0, 1], [48, 0, 0, 14], [84, 0, 0, 15], [100, 0, 0, 2], [7, 0, 0, 5], [96, 0, 0, 1],
		[28, 0, 0, 0], [2, 0, 0, 5], [177, 0, 0, 14], [80, 0, 0, 26], [84, 0, 0, 240], [116, 0, 0, 2], [7, 0, 0, 9],
		[96, 0, 0, 5], [28, 0, 0, 0], [37, 0, 30, 0], [177, 0, 0, 14], [80, 0, 0, 26], [84, 0, 0, 240], [116, 0, 0, 2],
		[12, 0, 0, 0], [7, 0, 0, 0], [80, 0, 0, 14], [21, 21, 0, 22], [21, 21, 0, 23], [177, 0, 0, 14], [80, 0, 0, 27],
		[69, 0, 18, 8], [40, 0, 0, 16], [2, 0, 0, 3], [48, 0, 0, 14], [84, 0, 0, 15], [100, 0, 0, 2], [7, 0, 0, 7],
		[96, 0, 0, 3], [28, 0, 0, 0], [2, 0, 0, 7], [177, 0, 0, 14], [80, 0, 0, 26], [84, 0, 0, 240], [116, 0, 0, 2],
		[7, 0, 0, 11], [96, 0, 0, 7], [28, 0, 0, 0], [53, 1, 0, 1480], [6, 0, 0, 262144], [6, 0, 0, 0]
	];
}

const u16 = (data, at) => (ord(data, at) ?? 0) * 256 + (ord(data, at + 1) ?? 0);

function query_name(data, at) {
	const labels = [];
	while (at < length(data) && length(labels) < 64) {
		const size = ord(data, at);
		if (!size)
			return lc(join('.', labels));
		if (size > 63)
			return null;
		push(labels, substr(data, at + 1, size));
		at += size + 1;
	}
	return null;
}

// Returns null if the name is missing or has not arrived yet.
function server_name(hello) {
	let at = 43;
	at += 1 + (ord(hello, at) ?? 0);
	at += 2 + u16(hello, at);
	at += 1 + (ord(hello, at) ?? 0);
	const end = at + 2 + u16(hello, at);
	at += 2;
	while (at + 4 <= end && at + 4 <= length(hello)) {
		const size = u16(hello, at + 2);
		if (u16(hello, at) == 0) {
			const name = u16(hello, at + 7);
			return name + 5 <= size && at + 9 + name <= length(hello) ? lc(substr(hello, at + 9, name)) : null;
		}
		at += 4 + size;
	}
	return null;
}

// waiting holds the first parts of split messages until the next packet of the same connection.
function packet_name(frame, waiting, now) {
	const kind = u16(frame, 12);
	const v6 = kind == 0x86dd;
	if (!v6 && kind != 0x0800)
		return null;
	const head = v6 ? 54 : 14 + (ord(frame, 14) & 15) * 4;
	const protocol = ord(frame, v6 ? 20 : 23);
	if (protocol == 17)
		return u16(frame, head + 2) == 53 ? query_name(frame, head + 20) : null;
	if (protocol != 6)
		return null;
	const start = head + (ord(frame, head + 12) >> 4) * 4;
	const size = (v6 ? 54 + u16(frame, 18) : 14 + u16(frame, 16)) - start;
	if (size <= 0)
		return null;
	const body = substr(frame, start, size);
	const flow = hexenc(substr(frame, v6 ? 22 : 26, v6 ? 32 : 8) + substr(frame, head, 2));
	const sequence = u16(frame, head + 4) * 65536 + u16(frame, head + 6);
	const first = ord(body, 0) == 22 && ord(body, 5) == 1;
	const previous = waiting[flow];
	if (!first && previous?.next != sequence)
		return null;
	const hello = first ? body : previous.data + body;
	const name = server_name(hello);
	if (!name && length(hello) < 5 + u16(hello, 3) && length(hello) < 16384) {
		if (!previous && length(waiting) >= 64)
			for (let key in keys(waiting))
				if (now - waiting[key].at > 5)
					delete waiting[key];
		if (previous || length(waiting) < 64)
			waiting[flow] = { next: (sequence + size) % 4294967296, data: hello, at: now };
	} else {
		delete waiting[flow];
	}
	return name;
}

function host_name(name) {
	const item = type(name) == 'string' ? geo.entry(name) : null;
	return item?.kind == 'domain' && !match(item.host, /\.(lan|local|arpa|home|internal)$/) ? item.host : null;
}

// Many unrelated sites share these domains, so a rule for the whole domain would be too wide.
const shared_domains = {
	'akamaiedge.net': true, 'akamaihd.net': true, 'akamaized.net': true, 'amazonaws.com': true, 'appspot.com': true,
	'azureedge.net': true, 'azurefd.net': true, 'azurewebsites.net': true, 'b-cdn.net': true, 'blogspot.com': true,
	'cdn77.org': true, 'cloudfront.net': true, 'edgekey.net': true, 'edgesuite.net': true, 'fastly.net': true,
	'firebaseapp.com': true, 'firebaseio.com': true, 'github.io': true, 'herokuapp.com': true, 'netlify.app': true,
	'pages.dev': true, 'vercel.app': true, 'web.app': true, 'windows.net': true, 'workers.dev': true
};

function base_domain(host) {
	const labels = split(host, '.');
	const last = n => join('.', slice(labels, -n));
	if (length(labels) > 2 && (shared_domains[last(2)] || (length(labels[-1]) == 2 &&
		match(labels[-2], /^(ac|co|com|edu|go|gob|gov|msk|ne|net|or|org|spb)$/))))
		return last(3);
	return length(labels) > 2 ? last(2) : host;
}

// Read the categories once: a separate lookup of every domain would take seconds.
function route_finder(ctx, target) {
	const active = ctx.get(conf, '@global[0]', 'enabled') == '1' ? settings.active_profile(ctx) : null;
	const describe = id => {
		if (id == '_default' || !id)
			id = active.default_node || '_direct';
		if (id == '_direct')
			return { kind: 'direct' };
		if (id == '_blackhole')
			return { kind: 'blocked' };
		const node = ctx.get_all(conf, id);
		return !node ? { kind: 'missing' } : node.protocol == '_balancing' ? { kind: 'auto' } :
			{ kind: 'node', name: node.remarks || id };
	};
	if (target == '@direct')
		return () => ({ kind: 'direct' });
	if (!active)
		return () => null;
	// A device with its own server does not follow the rules.
	if (target == '@shared' || (target && target != '@normal' && target != active['.name']))
		return () => target == '@shared' ? { kind: 'auto' } : describe(target);
	if (active.protocol != '_shunt' || active.type != 'Xray')
		return () => describe(active['.name']);
	const deadline = time() + 8;
	const rules = [];
	let budget = 393216;
	let partial = false;
	ctx.foreach(conf, 'shunt_rules', rule => {
		const id = rule['.name'];
		if (!active[id] || rule.group != active.shunt_group || rule.source || rule.port || rule.protocol)
			return;
		// The same shape as a category, so that one check covers both.
		const own = { domains: {}, exact: {}, keywords: [], regex: [] };
		const categories = [own];
		for (let value in settings.rule_entries(rule)) {
			const item = geo.entry(value);
			if (item?.kind == 'domain')
				own[item.exact ? 'exact' : 'domains'][item.host] = true;
			else if (index(value, 'keyword:') == 0)
				push(own.keywords, lc(substr(value, 8)));
			if (index(value, 'geosite:') != 0)
				continue;
			const category = geo.category_rules(ctx, value, deadline, budget);
			if (!category) {
				partial = true;
				continue;
			}
			budget -= category.bytes;
			push(categories, category);
		}
		push(rules, { categories, route: { ...describe(active[id]), rule: rule.remarks || id } });
	});
	const fallback = partial ? null : describe('_default');
	return host => {
		const item = geo.entry(host);
		for (let rule in rules) {
			for (let category in rule.categories)
				if (geo.category_matches(item, category))
					return rule.route;
		}
		return fallback;
	};
}

// The bridge that the device is connected to. It can differ from lan when there is a guest network.
function interface_of(ctx, mac) {
	for (let line in split(readfile('/proc/net/arp') ?? '', '\n')) {
		const fields = split(trim(line), /\s+/);
		if (lc(fields[3] ?? '') == mac && fields[2] != '0x0' && fields[5])
			return fields[5];
	}
	return ctx.get('network', 'lan', 'device') || 'br-lan';
}

function listen(mac, name) {
	const sock = net.create(net.AF_PACKET, net.SOCK_RAW, 0);
	const filter = filter_program(mac);
	// Set the filter before bind, otherwise packets of other devices can get through.
	if (sock?.setopt(net.SOL_SOCKET, net.SO_ATTACH_FILTER, { len: length(filter), filter }) &&
		sock.bind({ family: net.AF_PACKET, protocol: 3, interface: name, address: '00:00:00:00:00:00' }))
		return sock;
	sock?.close();
	return null;
}

// Runs in its own process. The job file is removed to stop it and replaced to start another one.
function collect(ctx) {
	const job = read(job_file);
	if (!job.id || !length(job.devices))
		return;
	const current = () => read(job_file).id == job.id;
	const state = { id: job.id, macs: map(job.devices, device => device.mac), state: 'starting', hosts: [] };
	const save = () => (!access(job_file) || current()) && write(state_file, state);
	const routes = {};
	const sources = [];
	// Every device has its own socket, so the kernel tells their packets apart.
	for (let number, device in job.devices) {
		const target = device.target ?? '';
		routes[target] ??= route_finder(ctx, target);
		const sock = listen(device.mac, interface_of(ctx, device.mac));
		if (sock)
			push(sources, { sock, device: number, route: routes[target], seen: {} });
	}
	const close = () => map(sources, source => source.sock.close());
	if (length(sources) != length(job.devices)) {
		close();
		state.state = 'failed';
		save();
		unlink(job_file);
		return;
	}
	const started = uptime();
	const waiting = {};
	let saved = 0;
	let errors = 0;
	let dirty = true;
	state.state = 'running';
	state.started = started;
	let now = started;
	let checked = time();
	while (now - started < time_limit && length(state.hosts) < host_limit && errors < 20) {
		// Busy connections wake the loop many times a second. Reading files once a second is enough.
		if (time() != checked) {
			checked = time();
			now = uptime();
			if (!current())
				break;
		}
		// Saving from time to time also shows that the process is alive.
		if ((dirty && now > saved) || now - saved >= 5) {
			save();
			saved = now;
			dirty = false;
		}
		// Poll returns every socket, also after a quiet half-second, and writes the result over the requested flags.
		const polled = net.poll(500, ...map(sources, source => [source.sock, net.POLLIN]));
		if (!length(filter(polled, item => item[1]))) {
			errors = 0;
			continue;
		}
		let received = false;
		for (let source in sources) {
			let frame;
			let count = 0;
			while (count < 128 && (frame = source.sock.recv(65536, net.MSG_DONTWAIT))) {
				count++;
				const host = host_name(packet_name(frame, waiting, now));
				if (!host || source.seen[host] || length(state.hosts) >= host_limit)
					continue;
				source.seen[host] = true;
				push(state.hosts, { host, base: base_domain(host), route: source.route(host), device: source.device });
				dirty = true;
			}
			received ||= count > 0;
		}
		// An interface that went down wakes up poll without packets.
		errors = received ? 0 : errors + 1;
	}
	close();
	state.state = 'done';
	state.elapsed = uptime() - started;
	save();
	if (current())
		unlink(job_file);
}

// Returns null if any of the devices is unknown or offline.
function chosen_devices(ctx, macs) {
	if (type(macs) != 'array' || !length(macs) || length(macs) > device_limit)
		return null;
	const online = {};
	for (let device in settings.dhcp_devices(ctx))
		if (device.ip && match(device.mac, mac_pattern))
			online[device.mac] = device;
	const devices = [];
	for (let mac in macs) {
		mac = type(mac) == 'string' ? lc(mac) : '';
		if (!online[mac])
			return null;
		push(devices, { mac, target: online[mac].target });
		// The same device twice would give every domain twice.
		delete online[mac];
	}
	return devices;
}

function start(ctx, chosen) {
	const devices = chosen_devices(ctx, chosen);
	if (!devices)
		return { state: 'invalid' };
	const macs = map(devices, device => device.mac);
	const id = hexenc(readfile('/dev/urandom', 8));
	if (system('umask 077; mkdir -p ' + dir) != 0 || length(id) != 16 ||
		!write(job_file, { id, devices }) || !write(state_file, { id, macs, state: 'starting', hosts: [] }) ||
		system('(umask 077; /usr/bin/ucode /usr/libexec/doxfie-capture) </dev/null >/dev/null 2>&1 &') != 0) {
		unlink(job_file);
		return { state: 'failed' };
	}
	return { state: 'starting', macs };
}

function stop() {
	unlink(job_file);
	return { state: 'done' };
}

// The list only grows, so the page asks for the part it does not have yet.
function view(id, from) {
	const state = read(state_file);
	if (!state.id)
		return { state: 'idle' };
	const offset = id == state.id && type(from) == 'int' && from > 0 ? from : 0;
	const active = state.state == 'running' || state.state == 'starting';
	const age = time() - (stat(state_file)?.mtime ?? 0);
	// The route tables can take up to ten seconds.
	const lost = active && age > 20;
	return {
		id: state.id, macs: state.macs ?? [], state: lost ? 'done' : state.state, offset, age,
		elapsed: state.elapsed ?? (state.started != null ? uptime() - state.started : 0),
		hosts: slice(state.hosts ?? [], offset), full: length(state.hosts ?? []) >= host_limit
	};
}

export { start, stop, view, collect, chosen_devices, packet_name, host_name, base_domain, route_finder };
