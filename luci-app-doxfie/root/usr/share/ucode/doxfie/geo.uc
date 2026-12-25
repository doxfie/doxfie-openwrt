'use strict';

import { access, open, popen, readfile, stat, unlink, writefile } from 'fs';

const dir = '/tmp/doxfie-geoview';
const tool = '/usr/bin/timeout -k 2 15 /usr/bin/geoview -lowmem=true -strict=true';
const host_pattern = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

function entry(input) {
	if (type(input) != 'string' || length(input) > 260)
		return null;
	const value = lc(trim(input));
	const category = match(value, /^(geosite|geoip):([a-z0-9][a-z0-9._!-]{0,63})$/);
	if (category)
		return { value, kind: category[1], code: category[2] };

	const address = match(value, /^([a-f0-9:.]+)(\/([0-9]{1,3}))?$/);
	const bytes = address ? iptoarr(address[1]) : null;
	if (bytes) {
		const bits = address[3] == null ? length(bytes) * 8 : +address[3];
		if (bits <= length(bytes) * 8)
			return { value: arrtoip(bytes) + (address[3] == null ? '' : '/' + bits),
				kind: 'ip', bytes, bits, prefix: address[3] != null };
	}
	const domain = match(value, /^((domain|full):)?(.+)$/);
	if (domain && length(domain[3]) <= 253 && match(domain[3], host_pattern))
		return { value: (domain[2] ?? 'domain') + ':' + domain[3], kind: 'domain',
			host: domain[3], exact: domain[2] == 'full' };
	return null;
}

function asset(ctx, kind) {
	const home = ctx.get('passwall2', '@global_rules[0]', 'v2ray_location_asset') || '/usr/share/v2ray';
	const path = replace(home, /\/+$/, '') + '/' + kind + '.dat';
	const info = stat(path);
	if (!info || info.type != 'file')
		return null;
	return { path, stamp: sprintf('%J', [path, info.ino, info.size, info.mtime, info.ctime]) };
}

function quote(value) {
	return "'" + replace(value, /'/g, "'\\''") + "'";
}

function cache_ready() {
	return access('/usr/bin/geoview') && system('umask 077; mkdir -p ' + dir) == 0;
}

// After an Xray update on a full router the databases may keep only the categories in use.
function code_error(items) {
	const codes = join(', ', items);
	return { state: 'geo_invalid_code', message: access('/etc/doxfie-components/geo') ?
		'Не удалось прочитать ' + codes + '. На роутере пока только часть категорий, полная база загрузится, когда хватит места' :
		'Не удалось прочитать коды: ' + codes };
}

function validate_codes(ctx, entries) {
	for (let kind in ['geosite', 'geoip']) {
		const codes = uniq(map(filter(entries, item => item.kind == kind), item => item.code));
		if (!length(codes))
			continue;
		const source = asset(ctx, kind);
		if (!source || !access('/usr/bin/geoview'))
			return { state: 'geo_unavailable' };
		if (system(tool + ' -type ' + kind + ' -input ' + quote(source.path) + ' -action extract -list ' +
			join(',', codes) + ' >/dev/null 2>/dev/null') != 0)
			return code_error(map(codes, code => kind + ':' + code));
	}
	return null;
}

function lookup(ctx, item) {
	const kind = item.kind == 'ip' ? 'geoip' : 'geosite';
	const source = asset(ctx, kind);
	if (!source || !cache_ready())
		return null;
	const value = item.host ?? item.value;
	const path = dir + '/lookup-' + kind;
	let cache;
	try {
		cache = json(readfile(path, 131072) ?? '');
	} catch {}
	if (cache?.stamp != source.stamp || type(cache?.items) != 'object')
		cache = { stamp: source.stamp, items: {} };
	if (cache.items[value] != null)
		return cache.items[value];

	const handle = popen(tool + ' -type ' + kind + ' -input ' + quote(source.path) +
		' -action lookup -value ' + value + ' 2>/dev/null', 'r');
	if (!handle)
		return null;
	const output = handle.read(65536) ?? '';
	if (handle.close() != 0)
		return null;
	const found = uniq(map(filter(split(output, '\n'), line => match(trim(line), /^[a-zA-Z0-9][a-zA-Z0-9._!@-]*$/)),
		line => kind + ':' + lc(trim(line))));
	if (length(keys(cache.items)) >= 48)
		delete cache.items[keys(cache.items)[0]];
	cache.items[value] = found;
	writefile(path, sprintf('%J', cache));
	return found;
}

function category_page(ctx, item, data) {
	const source = asset(ctx, item.kind);
	if (!source || !cache_ready())
		return { state: 'geo_unavailable' };
	const path = dir + '/' + item.kind;
	const stamp = source.stamp + ' ' + item.code;
	if (!access(path) || readfile(path + '.stamp', 4096) != stamp) {
		unlink(path + '.stamp');
		unlink(path);
		if (system('umask 077; ulimit -f 8192; ' + tool + ' -type ' + item.kind + ' -input ' +
			quote(source.path) + ' -action extract -regex=true -list ' + item.code + ' >' + path + ' 2>/dev/null') != 0) {
			unlink(path);
			return code_error([item.kind + ':' + item.code]);
		}
		writefile(path + '.stamp', stamp);
	}
	const file = open(path, 'r');
	if (!file)
		return { state: 'geo_unavailable' };
	const offset = data.offset;
	const search = lc(data.search);
	const entries = [];
	let total = 0;
	let matched = 0;
	let line;
	while ((line = file.read('line')) != null) {
		line = trim(line);
		if (!line)
			continue;
		total++;
		if (!search || index(lc(line), search) >= 0) {
			if (matched >= offset && length(entries) < 50)
				push(entries, line);
			matched++;
		}
	}
	file.close();
	return { state: 'done', geo: { category: item.value, total, matched, entries, offset, search } };
}

function ip_overlap(a, b) {
	if (!a || !b || a.kind != 'ip' || b.kind != 'ip' || length(a.bytes) != length(b.bytes))
		return false;
	const bits = a.bits < b.bits ? a.bits : b.bits;
	for (let i = 0; i * 8 < bits; i++) {
		const shift = i * 8 + 8 - bits;
		if (shift <= 0 ? a.bytes[i] != b.bytes[i] : (a.bytes[i] >> shift) != (b.bytes[i] >> shift))
			return false;
	}
	return true;
}

function matches(item, rule, categories) {
	if (index(categories, lc(rule)) >= 0)
		return true;
	const candidate = entry(rule);
	if (item.kind == 'ip')
		return ip_overlap(item, candidate);
	if (item.kind != 'domain' || candidate?.kind != 'domain')
		return false;
	return item.host == candidate.host || (!candidate.exact &&
		substr(item.host, -length(candidate.host) - 1) == '.' + candidate.host);
}

function category_rules(ctx, value, deadline, budget) {
	const category = entry(value);
	if (!category?.code || time() >= deadline || budget < 512)
		return null;
	const source = asset(ctx, category.kind);
	if (!source)
		return null;
	const seconds = deadline - time();
	if (seconds < 1)
		return null;
	const handle = popen('/usr/bin/timeout -k 1 ' + seconds +
		' /usr/bin/geoview -lowmem=true -strict=true -action convert -format json -type ' +
		category.kind + ' -input ' + quote(source.path) + ' -list ' + category.code + ' 2>/dev/null', 'r');
	if (!handle)
		return null;
	const max_output = budget < 262144 ? budget : 262144;
	const output = handle.read(max_output);
	const status = handle.close();
	if (status != 0 || !output || length(output) >= max_output)
		return null;
	try {
		const rules = json(output)?.rules;
		const result = { domains: {}, exact: {}, keywords: [], ip: [], regex: [], bytes: length(output) };
		for (let rule in rules ?? []) {
			for (let key in ['domain', 'domain_suffix', 'domain_keyword', 'domain_regex', 'ip_cidr']) {
				const values = type(rule[key]) == 'array' ? rule[key] : rule[key] ? [rule[key]] : [];
				for (let value in values) {
					if (key == 'domain')
						result.exact[lc(value)] = true;
					else if (key == 'domain_suffix')
						result.domains[lc(value)] = true;
					else if (key == 'domain_keyword')
						push(result.keywords, lc(value));
					else if (key == 'domain_regex') {
						try { push(result.regex, regexp(value, 'i')); } catch {}
					} else {
						const network = entry(value);
						if (network)
							push(result.ip, network);
					}
				}
			}
		}
		return result;
	} catch {
		return null;
	}
}

function category_matches(item, rules) {
	if (!rules)
		return false;
	if (item.kind == 'ip') {
		for (let network in rules.ip) {
			if (ip_overlap(item, network))
				return true;
		}
		return false;
	}
	if (item.kind != 'domain')
		return false;
	let domain = item.host;
	while (domain) {
		if (rules.domains[domain])
			return true;
		const dot = index(domain, '.');
		domain = dot < 0 ? null : substr(domain, dot + 1);
	}
	return rules.exact[item.host] || length(filter(rules.keywords, keyword => index(item.host, keyword) >= 0)) ||
		length(filter(rules.regex, pattern => match(item.host, pattern)));
}


export { entry, matches, lookup, category_page, validate_codes, category_rules, category_matches };
