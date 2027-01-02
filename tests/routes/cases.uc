
if (!access('/.doxfie-route-test'))
	die('Only run via run.sh');
function expect(ok, name) {
	if (!ok)
		die('FAIL ' + name + '\n');
	print('ok ', name, '\n');
}

// An HTTP 200 or a local FakeDNS address alone is not a DNS measurement.
const dnsQuery = dns.question('example.com');
const dnsAnswer = b64dec('AACBgAABAAIAAAAAB2V4YW1wbGUDY29tAAABAAHADAABAAEAAAAZAASsQpPzwAwAAQABAAAAGQAEaBQXmg==');
const dnsEmpty = '\x00\x00\x81\x80\x00\x01\x00\x00\x00\x00\x00\x00' + substr(dnsQuery, 12);
expect(dns.valid(dnsAnswer, dnsQuery, false), 'DoH valid A record');
expect(!dns.valid(dnsAnswer, dns.question('example.net'), false), 'DoH wrong question');
expect(!dns.valid(substr(dnsAnswer, 0, 38), dnsQuery, false), 'DoH truncated answer');
expect(!dns.valid(dnsEmpty, dnsQuery, false), 'DoH empty answer');
expect(dns.valid(dnsEmpty, dnsQuery, true), 'local fresh negative control');
expect(!dns.valid('\x00\x00\x81\x82' + substr(dnsEmpty, 4), dnsQuery, true), 'local SERVFAIL');
expect(!dns.valid(substr(dnsAnswer, 0, 41) + '\xc6\x12\x01\x02', dnsQuery, false), 'reject synthetic address');
expect(!dns.valid('<html>blocked</html>', dnsQuery, false), 'reject HTML');
expect(!dns.details(cursor()).current, 'no DNS selection for unknown layout');

// Only the two supported modes may manage the same four DoH listeners.
function dnsFixture(force, update, second, missing) {
	const listeners = ['127.0.0.1#5053', '127.0.0.1#5054', '127.0.0.53#53', '127.0.0.1#5055'];
	let proxy = "config main 'config'\n option force_dns '" + force + "'\n option dnsmasq_config_update '" +
		update + "'\n option notrack_dns '1'\n";
	let dhcp = "config dnsmasq\n option noresolv '1'\n option doh_backup_noresolv '-1'\n list doh_backup_server '8.8.8.8'\n";
	for (let key in listeners) {
		const parts = split(key, '#');
		proxy += "config https-dns-proxy\n option listen_addr '" + parts[0] + "'\n option listen_port '" +
			parts[1] + "'\n option resolver_url 'https://1.1.1.1/dns-query'\n";
		dhcp += " list server '" + key + "'\n list doh_server '" + key + "'\n";
	}
	for (let rule in ['/nalog.ru/127.0.0.1#5055', '/nalog.gov.ru/127.0.0.1#5055',
		'/mask.icloud.com/', '/mask-h2.icloud.com/', '/use-application-dns.net/'])
		if (rule != missing) dhcp += " list server '" + rule + "'\n";
	writefile('/etc/config/https-dns-proxy', proxy);
	writefile('/etc/config/dhcp', dhcp + (second ? 'config dnsmasq\n' : ''));
	return dns.details(cursor());
}
expect(dnsFixture('0', '0').current == 'cf', 'installer DNS layout');
expect(dnsFixture('1', '*').current == 'cf', 'single forced DNS layout');
expect(dnsFixture('1', '0').reason == 'config', 'reject mixed forced DNS layout');
expect(dnsFixture('0', '*').reason == 'config', 'reject mixed wildcard DNS layout');
expect(dnsFixture('1', '*', true).reason == 'config', 'reject wildcard with multiple dnsmasq instances');
expect(dnsFixture('1', '*', false, '/mask.icloud.com/').reason == 'config', 'reject implicit canary changes');
expect(dnsFixture('1', '*', false, '/nalog.ru/127.0.0.1#5055').reason == 'config', 'require tax split for forced DNS');
dnsFixture('1', '*');
const dnsPending = cursor();
dnsPending.set('dhcp', '@dnsmasq[0]', 'localttl', '30');
expect(dns.details(dnsPending).reason == 'unsaved', 'reject uncommitted DHCP edits');
unlink('/etc/config/https-dns-proxy');
unlink('/etc/config/dhcp');

// A failed request must never beat a successful one, even if it ended sooner.
const slowProbe = { ok: true, ms: 590 }, fastProbe = { ok: true, ms: 135 }, failedProbe = { ok: false, ms: null };
expect(best_probe(slowProbe, fastProbe).ms == 135 && best_probe(fastProbe, slowProbe).ms == 135, 'best service time in either order');
expect(best_probe(failedProbe, slowProbe).ok && best_probe(slowProbe, failedProbe).ok, 'one service success');
expect(!best_probe(failedProbe, failedProbe).ok && best_probe({ ms: 0 }, fastProbe).ms === 0, 'both failed or zero ms');
expect(server_pair('200 204 0.750 0|200 204 0.250 0').ms == 250, 'faster second server probe');
expect(server_pair('200 204 0.250 0|200 204 0.750 0').ms == 250, 'faster first server probe');
expect(server_pair('200 204 0.750 0|200 204 0.100 28').ms == 750, 'ignore failed curl despite HTTP 204');
expect(server_pair('200 503 0.100 0|200 204 0.750 0').ms == 750, 'ignore fast HTTP error');
expect(server_pair('200 000 0.100 28|200 503 0.200 0').code == 503, 'last error if both failed');
expect(server_pair('bad|200 204 0.250 0').ms == 250 && server_pair('200 204 0.250 0|').ms == 250, 'missing server sample');
expect(server_pair('000 000 4.000 28|200 000 5.000 28').state == 'timeout', 'two server timeouts');

// A failed scheduled update is repeated once an hour, four times a day.
const updatesFile = '/etc/doxfie-updates-status.json', updatesNow = time();
const updatesCtx = { get_all: () => ({ geo_enabled: '1', geo_time: '00:00' }), get: () => null };
const geoDue = () => index(updates.due(updatesCtx, { managed: false }, localtime(updatesNow)), 'geo') >= 0;
function anHourLater() {
	const saved = json(readfile(updatesFile));
	saved.geo.retry.at -= 3600;
	writefile(updatesFile, sprintf('%J', saved));
}
expect(geoDue(), 'update is due');
for (let attempt = 1; attempt < 4; attempt++) {
	updates.record('geo', 'failed', updatesNow, updatesNow);
	expect(!geoDue(), 'failed update waits ' + attempt);
	updates.record('geo', 'failed', updatesNow, null);
	expect(!geoDue(), 'manual failure does not reset the wait ' + attempt);
	anHourLater();
	expect(geoDue(), 'failed update is due again ' + attempt);
}
updates.record('geo', 'failed', updatesNow, updatesNow);
expect(!geoDue() && !json(readfile(updatesFile)).geo.retry, 'no more attempts today');
unlink(updatesFile);
updates.record('geo', 'failed', updatesNow, updatesNow);
updates.record('geo', 'done', updatesNow, null);
expect(!geoDue(), 'manual success replaces the failed update');
unlink(updatesFile);
updates.record('geo', 'done', updatesNow, null);
expect(geoDue(), 'manual update alone keeps the schedule');
updates.record('geo', 'done', updatesNow, updatesNow);
expect(!geoDue(), 'done for today');
unlink(updatesFile);

// Draft checks must not persist a node or return its credentials through the operation result.
const previewCtx = cursor();
const sampleDraft = { id: '', name: 'Test', auth: 'none', kind: 'socks5', host: '127.0.0.1', port: 1080 };
expect(settings.proxy_draft(previewCtx, sampleDraft).state == 'valid', 'validate proxy before saving');
expect(settings.proxy_draft(previewCtx, { ...sampleDraft, port: 65536 }).state == 'invalid', 'reject invalid draft port');
expect(settings.proxy_draft(previewCtx, { ...sampleDraft, auth: 'keep' }).state == 'invalid', 'new proxy cannot request saved credentials');
expect(settings.proxy_draft(previewCtx, { ...sampleDraft, kind: 'https', sni: 'proxy.example.org' }).state == 'valid', 'custom proxy SNI');
expect(settings.proxy_draft(previewCtx, { ...sampleDraft, kind: 'https' }).state == 'invalid', 'HTTPS IP requires SNI');
expect(settings.proxy_draft(previewCtx, { ...sampleDraft, auth: 'set', username: 'test', password: '' }).state == 'invalid', 'reject incomplete credentials');
expect(!length(previewCtx.changes(conf) ?? {}), 'draft validation leaves UCI unchanged');

const savedProxy = settings.proxy_public(previewCtx.get_all(conf, 'proxy1'));
const editDraft = { ...sampleDraft, id: 'proxy1', revision: savedProxy.revision, port: savedProxy.port,
	auth: 'set', username: 'test', password: 'fixture' };
expect(settings.save_proxy(previewCtx, editDraft).state == 'valid', 'save edited proxy in isolated cursor');
const editedProxy = settings.proxy_public(previewCtx.get_all(conf, 'proxy1'));
expect(editedProxy.authenticated && !editedProxy.password && !editedProxy.username, 'redact proxy credentials');
const retained = { ...editDraft, revision: editedProxy.revision, auth: 'keep' };
expect(settings.proxy_draft(cursor(), { ...retained, revision: 'stale' }).state == 'conflict', 'reject stale draft');

// Validate the RPC inputs independently of LuCI.
const original = readfile('/etc/config/passwall2');

// New device routes never start a dedicated proxy. Seed legacy ACLs directly.
const deviceCtx = cursor();
const deviceMac = '02:00:00:00:00:01', aclId = 'dx_mac_020000000001';
writefile('/tmp/dhcp.leases', '0 ' + deviceMac + ' 192.0.2.15 * *\n');
function deviceChange(expected, target, wanted) {
	const before = sprintf('%J', deviceCtx.get_all(conf));
	const result = settings.device_route(deviceCtx, settings.active_profile(deviceCtx),
		{ mac: deviceMac, expected, target, profile: 'profile' });
	expect(result.state == wanted, 'device ' + expected + ' to ' + target + ' ' + wanted);
	if (wanted == 'valid')
		expect(settings.dhcp_devices(deviceCtx)[0].target == target, 'read device target ' + target);
	else {
		expect(before == sprintf('%J', deviceCtx.get_all(conf)), 'rejected device route leaves UCI intact');
		if (wanted == 'invalid')
			expect(length(result.message) > 0, 'old client receives explanation');
	}
}
for (let target in ['@shared', 'srv', 'proxy1', 'profile'])
	deviceChange('@normal', target, 'invalid');
deviceChange('@normal', '@direct', 'valid');
deviceChange('@normal', '@direct', 'conflict');
deviceChange('@direct', '@normal', 'valid');
for (let target in ['@shared', 'srv', 'proxy1']) {
	for (let next in ['@normal', '@direct']) {
		deviceCtx.set(conf, aclId, 'acl_rule');
		const options = { enabled: '1', mode: '1', sources: [deviceMac], doxfie_owner: '1',
			doxfie_mac: deviceMac, node: target == '@shared' ? 'doxfie_auto_profile' : target };
		for (let key in options)
			deviceCtx.set(conf, aclId, key, options[key]);
		expect(settings.dhcp_devices(deviceCtx)[0].target == target, 'read legacy device ' + target);
		if (target == 'proxy1')
			expect(length(settings.proxy_references(deviceCtx, ['proxy1']).proxy1) > 1, 'device retains proxy reference');
		deviceChange(target, target == 'srv' ? '@shared' : 'srv', 'invalid');
		deviceChange(target, next, 'valid');
		if (next == '@direct') {
			expect(!deviceCtx.get(conf, aclId, 'node'), 'direct device has no node');
			deviceChange('@direct', '@normal', 'valid');
		}
		expect(!deviceCtx.get_all(conf, aclId), 'inherit deletes ACL');
		deviceChange('@normal', target, 'invalid');
	}
}
deviceCtx.set(conf, aclId, 'acl_rule');
deviceChange('@normal', '@direct', 'conflict');
deviceChange('@normal', '@normal', 'conflict');
const otherMac = '02:00:00:00:00:02';
const changes = [
	{ mac: deviceMac, expected: '@normal', target: '@normal', expectedAlias: '', alias: 'Планшет' },
	{ mac: otherMac, expected: '@normal', target: '@direct', expectedAlias: '', alias: 'TV' }
];
function batchDevices(items) {
	const c = cursor();
	return settings.action('devices_save', { changes: items, profile: 'profile', revision: 'r' },
		c, settings.active_profile(c), [], { revision: 'r' });
}
writefile('/tmp/dhcp.leases', '0 ' + deviceMac + ' 192.0.2.15 * *\n1 ' + otherMac + ' 192.0.2.16 tv *\n');
expect(length(settings.dhcp_devices(cursor())) == 1, 'expired lease ignored');
expect(batchDevices(changes).state == 'conflict' && readfile('/etc/config/passwall2') == original,
	'missing second device leaves first rename uncommitted');
writefile('/tmp/dhcp.leases', '0 ' + deviceMac + ' 192.0.2.15 * *\n0 ' + otherMac + ' 192.0.2.16 tv *\n');
expect(batchDevices([changes[0], changes[0]]).state == 'conflict', 'duplicate MAC rejected');
expect(batchDevices([{ ...changes[0], alias: 'unsafe\nname' }]).state == 'invalid', 'control character rejected');
expect(batchDevices([changes[0]]).state == 'done', 'rename without restart');
expect(batchDevices([changes[0]]).state == 'conflict', 'stale alias rejected');
unlink('/tmp/dhcp.leases');
const savedDevice = settings.dhcp_devices(cursor())[0];
expect(savedDevice.mac == deviceMac && savedDevice.alias == 'Планшет' && !savedDevice.ip &&
	savedDevice.target == '@normal', 'saved name survives loss of lease without creating a route');
expect(batchDevices([{ ...changes[0], alias: '', expectedAlias: 'Планшет' }]).state == 'done' &&
	!length(settings.dhcp_devices(cursor())), 'clear offline name');
writefile('/tmp/dhcp.leases', '0 ' + deviceMac + ' 192.0.2.15 * *\n0 ' + otherMac + ' 192.0.2.16 tv *\n');
const pair = [{ ...changes[0], target: '@direct' }, changes[1]];
expect(batchDevices(pair).state == 'failed' && !settings.dhcp_devices(cursor())[0].alias,
	'unavailable worker restores the entire batch');
writefile('/usr/libexec/doxfie-worker', "import { writefile } from 'fs'; writefile('/tmp/launched', 'ok');");
expect(batchDevices(pair).state == 'running', 'one apply job for two routes and names');
const jobData = json(readfile('/tmp/doxfie-job/job'));
expect(jobData.action == 'apply' && jobData.requested == 'devices_save', 'poll batch by requested action');
const savedPair = settings.dhcp_devices(cursor());
expect(length(savedPair) == 2 && length(filter(savedPair, item => item.target == '@direct' && item.alias)) == 2,
	'both device routes and names committed together');
for (let retry = 0; retry < 20 && !access('/tmp/launched'); retry++)
	sleep(10);
expect(access('/tmp/launched'), 'batch worker started');
unlink('/usr/libexec/doxfie-worker');
unlink('/tmp/doxfie-job/job');
system('rmdir /tmp/doxfie-job');
unlink('/var/run/doxfie-operation');
unlink('/tmp/dhcp.leases');
writefile('/etc/config/passwall2', original);

const listid = 'dx_list_1';
const listdata = {
	id: listid, name: 'Changed', strict: true, target: 'proxy1', entries: ['domain:private.example.org', '127.0.0.2/32'],
	profile: 'profile', revision: trim(run('sha256sum /etc/config/passwall2') ?? ''), allowed: true, shared_target: 'srv'
};
listdata.revision = substr(listdata.revision, 0, 64);
function listtest(args, want) {
	const c = cursor();
	const result = settings.list_change(c, settings.active_profile(c), {...listdata, ...args}, args.allowed ?? true, 'srv');
	expect(result.state == want, 'list ' + (args.target ?? 'proxy') + ' ' + result.state + ' expected ' + want);
	return settings.active_profile(c);
}
let current = listtest({}, 'valid');
expect(current.dx_list_1_dof_proxy == 'proxy1', 'proxy pinned');
current = listtest({target: 'srv'}, 'valid');
expect(!current.dx_list_1_dof_proxy && current.dx_list_1_dof_group == 'sub', 'unpin proxy');
listtest({target: '@shared'}, 'invalid');
listtest({target: '@shared', strict: false}, 'valid');
const listctx = cursor(), listprofile = settings.active_profile(listctx);
const listplan = settings.auto_plan(listctx, listprofile, settings.route_nodes(listctx).nodes);
const autosave = settings.list_change(listctx, listprofile,
	{...listdata, strict: false, target: '@shared', auto: true}, true, listplan.id);
expect(autosave.state == 'valid' && settings.active_profile(listctx).dx_list_1 == listplan.id &&
	!listctx.get(conf, listplan.id, 'fallback_node'), 'list can initialize auto with one server');
listtest({target: '_blackhole', allowed: false}, 'invalid');
listtest({target: '_direct', allowed: false}, 'invalid');
listtest({revision: 'stale'}, 'conflict');
listtest({entries: []}, 'invalid');

function preset_entries(pid, target, strict) {
	return map(settings.presets().presets, p => ({
		id: p.id, enabled: p.id == pid, strict: p.id == pid && strict, target,
		expected: '', expected_linked: false, expected_strict: false
	}));
}

function preset(pid, target, strict, want, stored) {
	const c = cursor(), active = settings.active_profile(c);
	const entries = preset_entries(pid, target, strict);
	const nodes = settings.route_nodes(c);
	const result = settings.configured_routes(c, active, {presets: entries},
		[...nodes.nodes, ...nodes.proxies], {linked: [], stored_target: stored});
	expect(result.state == want, pid + ' ' + target + ' ' + result.state + ' expected ' + want);
	return settings.active_profile(c);
}
const first = cursor(), start = settings.active_profile(first), pool = settings.route_nodes(first).nodes;
const wizardPlan = settings.auto_plan(first, start, pool);
// A mixed Sites save validates against one snapshot and never commits a partial draft.
const batchList = { ...listdata, remove: false };
const batchNew = { ...batchList, id: '', name: 'New', strict: false, target: '@shared', entries: ['domain:new.example.net'] };
const batchData = {
	profile: 'profile', lists_revision: listdata.revision,
	presets: preset_entries('telegram', 'srv', false),
	shared: { linked: [], plan: wizardPlan, auto_id: wizardPlan.id },
	lists: [batchList, batchNew]
};
const batchCtx = cursor();
const batchResult = settings.sites_change(batchCtx, batchData);
expect(batchResult.state == 'valid' && batchCtx.get(conf, 'profile', 'dx_telegram') == 'srv' &&
	batchCtx.get(conf, listid, 'remarks') == 'Changed' && batchCtx.get(conf, 'profile', 'dx_list_2') == wizardPlan.id,
	'mixed sites batch ' + batchResult.state);
expect(list_save(batchData, true).state == 'list_restart_confirmation' &&
	original == readfile('/etc/config/passwall2'), 'one restart confirmation, no early commit');
expect(list_save({ ...batchData, lists: [batchList, { ...batchNew, name: '' }] }, true).state == 'invalid' &&
	original == readfile('/etc/config/passwall2'), 'invalid later list cancels all edits');
expect(settings.sites_change(cursor(), { ...batchData, lists_revision: 'stale' }).state == 'conflict', 'batch stale revision');
expect(settings.sites_change(cursor(), { ...batchData, lists: [batchList, batchList] }).state == 'conflict', 'batch duplicate id');
const duplicateBatch = { ...batchData, presets: null, lists: [batchNew, { ...batchNew, name: 'Other' }] };
expect(settings.sites_change(cursor(), duplicateBatch).state == 'list_overlap', 'batch detects overlap between new lists');
expect(settings.sites_change(cursor(), { ...duplicateBatch, accept_overlap: true }).state == 'valid', 'batch accepts confirmed overlaps');
const listCheck = (id, entries, profile) => settings.list_check(cursor(), { id, profile: profile ?? 'profile', entries });
const used = listCheck('', ['domain:sub.private.example.org', 'domain:new.example.net']);
expect(used.state == 'done' && length(used.warnings) == 1 && used.warnings[0].value == 'domain:sub.private.example.org' &&
	original == readfile('/etc/config/passwall2'), 'list check names the used entry');
expect(!length(listCheck(listid, ['domain:private.example.org']).warnings), 'list check skips its own list');
expect(listCheck('', ['not a domain']).state == 'invalid' && listCheck('', ['domain:a.net'], 'other').state == 'conflict', 'list check rejects bad data');
const deleted = cursor();
expect(settings.sites_change(deleted, { ...batchData, lists: [{ ...batchList, remove: true }] }).state == 'valid' &&
	!deleted.get(conf, listid), 'batch stages deletion');
const wizardResult = settings.configured_routes(first, start,
	{wizard: true, presets: preset_entries('claude', '@shared', true)}, pool,
	{linked: [], plan: wizardPlan, auto_id: wizardPlan.id});
expect(wizardResult.state == 'valid' && settings.active_profile(first).doxfie_setup == 'checking' &&
	settings.active_profile(first).dx_claude == wizardPlan.id, 'wizard initializes auto without a default picker');
current = preset('claude', '@shared', false, 'valid', 'srv');
expect(current.dx_claude == 'srv' && !current.dx_claude_dof_strict, 'Claude can run without protection');
current = preset('claude', '@shared', true, 'valid', 'srv');
expect(current.dx_claude == 'srv' &&
	!current.dx_claude_dof_name && current.doxfie_shared_rules[0] == 'dx_claude', 'shared membership');
preset('openai', '@shared', false, 'choose_shared', null);
preset('openai', '@shared', true, 'invalid', 'srv');
preset('openai', 'proxy1', true, 'invalid', null);
preset('openai', '_blackhole', true, 'invalid', null);
const legacy = cursor();
for (let key, value in { dx_openai: 'proxy1', dx_openai_dof_strict: '1', dx_openai_dof_proxy: 'proxy1',
	dx_openai_dof_name: 'Old', dx_openai_dof_group: 'Group', dx_claude_dof_strict: '1', dx_claude: 'srv' })
	legacy.set(conf, 'profile', key, value);
expect(settings.reconcile_catalog(legacy, settings.presets(), settings.presets()), 'upgrade strict OpenAI');
const upgraded = settings.active_profile(legacy);
expect(upgraded.dx_openai == 'proxy1' && !upgraded.dx_openai_dof_strict && !upgraded.dx_openai_dof_proxy &&
	!upgraded.dx_openai_dof_name && !upgraded.dx_openai_dof_group && upgraded.dx_claude_dof_strict == '1' &&
	upgraded.dx_list_1_dof_strict == '1', 'preserve routes and unrelated locks');
legacy.set(conf, 'profile', 'dx_openai', '_blackhole');
legacy.set(conf, 'profile', 'dx_openai_dof_strict', '1');
expect(settings.retire_openai_protection(legacy) && settings.active_profile(legacy).dx_openai == '_blackhole',
	'keep blocked OpenAI closed on restore');
preset('gemini', '@shared', true, 'invalid', 'srv');
preset('openai', '_direct', true, 'invalid', null);
preset('claude', '_blackhole', true, 'valid', null);
current = preset('claude', 'proxy1', true, 'valid', null);
expect(current.dx_claude_dof_proxy == 'proxy1', 'preset proxy');

// A linked rule must follow the shared target even when the previous id is live.
let c = cursor();
c.set(conf, 'profile', 'dx_claude', 'srv');
c.set(conf, 'profile', 'dx_claude_dof_strict', '1');
c.set(conf, 'profile', 'doxfie_shared_rules', ['dx_claude']);
expect(c.commit(conf) && perform('leak_check', {}).protection.routes, 'shared diagnostic live');
c.set(conf, 'profile', 'doxfie_shared_target', 'missing');
c.delete(conf, 'profile', 'doxfie_shared_name');
expect(c.commit(conf) && !perform('leak_check', {}).protection.routes, 'shared diagnostic stale');
expect(settings.restore_passwall(original), 'restore diagnostic fixture');

c = cursor();
let a = settings.active_profile(c);
expect(length(settings.route_nodes(c).nodes) == 1 &&
	length(settings.route_nodes(c).proxies) == 1, 'separate targets');
c.set(conf, 'profile', listid, 'srv');
expect(strict_routes(c, settings.active_profile(c), null) &&
	c.get(conf, 'profile', listid) == 'proxy1', 'pinned proxy over stale live target');
c.delete(conf, 'proxy1');
expect(strict_routes(c, settings.active_profile(c), null) &&
	c.get(conf, 'profile', listid) == '_blackhole', 'lost proxy blocks');
let shared = {...a, dx_claude: 'srv', dx_claude_dof_strict: '1', doxfie_shared_rules: ['dx_claude']};
expect(strict_shared_target(c, shared) == 'srv', 'shared live');
c.delete(conf, 'srv');
expect(strict_shared_target(c, shared) == '_blackhole', 'shared lost');
expect(strict_routes(c, shared, null) &&
	c.get(conf, 'profile', 'dx_claude') == '_blackhole', 'protected shared preset blocked');
c = cursor();
c.set(conf, 'profile', listid, '_blackhole');
current = settings.active_profile(c);
expect(settings.list_change(c, current, {...listdata, target: '_blackhole'}, false, 'srv').state == 'conflict', 'uncommitted changes');
c = cursor();

// Exercise the launch failure and the simulated restart failure separately.
c.set(conf, 'profile', 'remarks', 'rollback');
writefile('/tmp/full', '1');
const fullFlash = store.explain(settings.commit_apply(c, 'rules'));
expect(fullFlash.state == 'failed' && match(fullFlash.message, /место/) &&
	original == readfile('/etc/config/passwall2'), 'full flash refuses a commit');
unlink('/tmp/full');
settings.finish({ state: 'running', action: 'restart' });
expect(settings.commit_apply(c, 'rules').state == 'busy' &&
	original == readfile('/etc/config/passwall2'), 'failed launch restored');
unlink('/var/run/doxfie-operation');
expect(list_save(listdata).state == 'list_restart_confirmation', 'restart confirmation');
expect(list_save({...listdata, accept_restart: true}).state == 'list_restored' &&
	original == readfile('/etc/config/passwall2'), 'list rollback');
c = cursor();
unlink('/tmp/restarted');
const failedBatch = list_save({ ...batchData, accept_restart: true }, true);
expect(failedBatch.state == 'failed' && original == readfile('/etc/config/passwall2'), 'batch rollback on failed restart');
expect(list_save({ ...batchData, accept_restart: true }, true).state == 'done' &&
	cursor().get(conf, listid, 'remarks') == 'Changed' && cursor().get(conf, 'profile', 'dx_telegram') == 'srv',
	'batch persists lists and routes');
expect(settings.restore_passwall(original), 'restore after batch');
let entries = preset_entries('claude', 'proxy1', true);
let nodes = settings.route_nodes(c);
expect(settings.configured_routes(c, settings.active_profile(c), {presets: entries},
		[...nodes.nodes, ...nodes.proxies], {linked: []}).state == 'valid', 'save protected preset');
c.delete(conf, 'proxy1');
expect(c.commit(conf) && restart(), 'restart missing proxy');
c = cursor();
a = settings.active_profile(c);
expect(a.dx_list_1 == '_blackhole' &&
	!a.dx_list_1_fakedns && a.dx_list_1_dof_proxy == 'proxy1', 'blocked without fake');
listdata.revision = substr(run('sha256sum /etc/config/passwall2'), 0, 64);
current = listtest({target: '_blackhole', allowed: false}, 'valid');
expect(current.dx_list_1_dof_proxy == 'proxy1', 'blocked pin preserved');
expect(a.dx_claude == '_blackhole' && !a.dx_claude_fakedns && a.dx_claude_dof_proxy == 'proxy1', 'preset blocked');
expect(perform('leak_check', {}).protection.routes, 'blocked routes diagnostic');
const snapshot = settings.passwall_snapshot();
writefile('/etc/config/passwall2', sprintf('%1048577s', 'x'));
expect(!settings.passwall_snapshot(), 'oversized snapshot refused');
expect(settings.restore_passwall(snapshot), 'restore snapshot');
c = cursor();

// Test recovery after replacement of subscription and personal nodes.
function mocknode(ctx, id, name, group, port) {
	expect(ctx.set(conf, id, 'nodes') && ctx.set(conf, id, 'type', 'Xray') &&
		ctx.set(conf, id, 'protocol', group == 'proxy' ? 'socks' : 'vless') && ctx.set(conf, id, 'remarks', name) &&
		ctx.set(conf, id, 'group', group) && ctx.set(conf, id, 'port', port) &&
		ctx.set(conf, id, 'address', '127.0.0.1'), 'mock ' + id);
}
mocknode(c, 'proxy2', 'Local', 'proxy', '19998');
expect(strict_target(c, a, null, listid) == '_blackhole', 'same-name personal proxy cannot replace pinned id');
mocknode(c, 'proxy1', 'Changed label', 'proxy', '19998');
expect(strict_routes(c, a, null) && settings.sync_rule_fakedns(c, 'profile'), 'reconnect proxy');
let restored = settings.active_profile(c);
expect(restored.dx_claude == 'proxy1' && restored.dx_list_1 == 'proxy1' && restored.dx_list_1_fakedns == '1' &&
	restored.dx_claude_fakedns == '1', 'original proxy id recovers both and fake');
c = cursor();
let pinned = {
	...a, dx_list_1: 'srv', dx_list_1_dof_group: 'sub',
	dx_list_1_dof_name: 'QA [RU-bridge]', dx_list_1_dof_proxy: null
};
expect(strict_target(c, pinned, null, listid) == 'srv', 'live pinned server');
c.delete(conf, 'srv');
expect(strict_target(c, pinned, pinned, listid) == '_blackhole', 'missing server');
mocknode(c, 'other', 'QA [RU-bridge]', 'foreign', '443');
expect(strict_target(c, pinned, pinned, listid) == '_blackhole', 'wrong group blocked');
mocknode(c, 'newid', 'QA [RU-bridge]', 'sub', '443');
expect(strict_target(c, pinned, pinned, listid) == 'newid', 'unique renewed id');
expect(strict_shared_target(c, a) == 'newid', 'manual shared renewed id');
mocknode(c, 'duplicate', 'QA [RU-bridge]', 'sub', '443');
expect(strict_target(c, pinned, pinned, listid) == '_blackhole', 'ambiguous replacement blocked');
expect(strict_shared_target(c, a) == '_blackhole', 'ambiguous manual shared blocked');

const auto = {...a, doxfie_shared_mode: 'auto', doxfie_shared_target: 'balance'};
c.set(conf, 'balance', 'nodes');
for (let key, value in {
	type: 'Xray', protocol: '_balancing', node_add_mode: 'manual',
	doxfie_owner: 'profile', balancing_node: ['newid'], fallback_node: 'duplicate'
})
	c.set(conf, 'balance', key, value);
expect(strict_shared_target(c, auto) == 'balance', 'auto with valid peers');
c.delete(conf, 'duplicate');
expect(strict_shared_target(c, auto) == '_blackhole', 'auto missing fallback');
c.delete(conf, 'balance', 'fallback_node');
expect(strict_shared_target(c, auto) == 'balance', 'auto singleton no fallback');
mocknode(c, 'personal', 'Local', 'proxy', '19998');
c.set(conf, 'balance', 'fallback_node', 'personal');
expect(strict_shared_target(c, auto) == '_blackhole', 'auto rejects personal fallback');
c.delete(conf, 'balance', 'fallback_node');
c.delete(conf, 'newid');
expect(strict_shared_target(c, auto) == '_blackhole', 'auto missing peer');

// Moving one service to auto must not change another manual or protected route.
expect(settings.restore_passwall(original), 'restore auto fixture');
c = cursor();
mocknode(c, 'extra', 'DE [RU-bridge]', 'sub', '443');
mocknode(c, 'travel', '🇷🇺 Россия', 'sub', '443');
expect(settings.is_server(c.get_all(conf, 'travel')) && !settings.auto_peer(c.get_all(conf, 'travel')),
	'Russia is available manually but excluded from subscription auto peers');
mocknode(c, 'outside', 'Other [RU-bridge]', 'other', '443');
mocknode(c, 'marked', '🇵🇱 Польша', 'sub', '443');
expect(sync_auto_exclusion(c, c.get_all(conf, 'marked'), true) &&
	settings.is_server(c.get_all(conf, 'marked')) && !settings.auto_peer(c.get_all(conf, 'marked')),
	'marked country remains selectable manually');
c.set(conf, 'marked', 'remarks', '🇦🇹 Австрия');
expect(!settings.auto_peer(c.get_all(conf, 'marked')), 'exclusion survives local rename');
expect(sync_auto_exclusion(c, c.get_all(conf, 'marked'), null) && settings.auto_peer(c.get_all(conf, 'marked')),
	'removing the marker clears cached exclusion');
expect(sync_auto_exclusion(c, c.get_all(conf, 'travel'), false) && settings.auto_peer(c.get_all(conf, 'travel')) &&
	sync_auto_exclusion(c, c.get_all(conf, 'travel'), null), 'explicit false overrides old name fallback');
sync_auto_exclusion(c, c.get_all(conf, 'marked'), true);
const group = settings.auto_plan(c, settings.active_profile(c), settings.route_nodes(c).nodes);
expect(length(group.ids) == 2 && index(group.ids, 'srv') >= 0 && index(group.ids, 'extra') >= 0,
	'auto includes both subscription servers and excludes other groups');
expect(c.set(conf, group.id, 'nodes') && c.set(conf, group.id, 'protocol', '_balancing') &&
	!settings.auto_plan(c, settings.active_profile(c), settings.route_nodes(c).nodes), 'foreign balancer protected');
c.set(conf, group.id, 'doxfie_owner', 'profile');
c.set(conf, group.id, 'fallback_node', 'srv');
c.set(conf, group.id, 'balancing_node', ['extra']);
c.set(conf, 'profile', 'dx_claude', 'srv');
c.set(conf, 'profile', 'dx_claude_dof_strict', '1');
c.set(conf, 'profile', 'doxfie_shared_rules', ['dx_claude']);
const mixed = preset_entries('claude', 'srv', true);
for (let entry in mixed) {
	if (entry.id == 'claude') {
		entry.expected = 'srv';
		entry.expected_strict = true;
		entry.expected_linked = true;
	}
	if (entry.id == 'openai') {
		entry.enabled = true;
		entry.strict = false;
		entry.target = '@shared';
	}
}
const migration = settings.configured_routes(c, settings.active_profile(c), { presets: mixed },
	settings.route_nodes(c).nodes, { linked: ['dx_claude'], auto_id: group.id, plan: group, stored_target: 'srv' });
expect(migration.state == 'valid', 'save mixed auto and manual rules');
const after = settings.active_profile(c), balance = c.get_all(conf, group.id);
expect(!balance.fallback_node && length(balance.balancing_node) == 2 && balance.balancingStrategy == 'leastPing',
	'former fallback participates in auto');
expect(length(after.doxfie_shared_rules) == 1 && after.doxfie_shared_rules[0] == 'dx_openai' &&
	after.dx_claude == 'srv' && after.dx_claude_dof_name && after.dx_openai == group.id &&
	!after.dx_openai_dof_strict && after.dx_claude_dof_strict == '1' && strict_shared_target(c, after) == group.id, 'strict mixed routes preserved');
expect(after.dx_list_1 == 'proxy1' && after.default_node == '_direct', 'lists and direct route preserved');
c.set(conf, group.id, 'balancing_node', ['extra', 'travel', 'srv']);
c.set(conf, group.id, 'fallback_node', 'travel');
c.set(conf, 'profile', 'dx_list_1', 'travel');
expect(settings.migrate_auto(c) && settings.migrate_auto(c) &&
	join(',', c.get(conf, group.id, 'balancing_node')) == 'extra,srv' &&
	!c.get(conf, group.id, 'fallback_node') && c.get(conf, 'profile', 'dx_list_1') == 'travel',
	'upgrade removes Russia from auto and fallback only, preserving order and manual routes');
expect(settings.restore_passwall(snapshot), 'restore before rollback test');

// A locked server rejects edits until the lock is removed.
const lockctx = cursor();
for (let key, value in { dx_claude: 'srv', dx_claude_dof_strict: '1' })
	lockctx.set(conf, 'profile', key, value);
mocknode(lockctx, 'srv', 'QA [RU-bridge]', 'sub', '443');
mocknode(lockctx, 'other', 'Other [RU-bridge]', 'sub', '443');
lockctx.set(conf, 'profile', 'doxfie_shared_rules', ['dx_claude', 'dx_openai']);
lockctx.commit(conf);
function lock(data) {
	const c = cursor();
	return settings.preset_lock(c, settings.active_profile(c), { id: 'claude', profile: 'profile', expected: 'srv', ...data }).state;
}
function claude_edit(changes) {
	const c = cursor(), nodes = settings.route_nodes(c);
	const entries = preset_entries('claude', 'srv', true);
	for (let entry in entries) {
		const id = 'dx_' + entry.id, active = settings.active_profile(c);
		entry.expected = active[id] ?? '';
		entry.expected_strict = active[id + '_dof_strict'] == '1';
		if (entry.id == 'claude')
			for (let key in changes)
				entry[key] = changes[key];
	}
	return settings.configured_routes(c, settings.active_profile(c), { presets: entries },
		[...nodes.nodes, ...nodes.proxies], { linked: [], stored_target: 'srv' }).state;
}
expect(lock({ locked: true, id: 'telegram' }) == 'invalid', 'only protected services can be locked');
expect(lock({ locked: true, expected: 'other' }) == 'conflict', 'lock rejects a stale server');
expect(lock({ locked: true }) == 'done' && cursor().get(conf, 'profile', 'dx_claude_dof_lock') == '1', 'lock saved');
const locked = settings.active_profile(cursor());
expect(sprintf('%J', locked.doxfie_shared_rules) == '[ "dx_openai" ]' && locked.dx_claude == 'srv' &&
	locked.dx_claude_dof_name == 'QA [RU-bridge]' && !locked.dx_claude_dof_proxy, 'locked rule leaves the shared server');
expect(claude_edit({}) == 'valid', 'other rules can be saved with a locked server');
expect(claude_edit({ target: 'other' }) == 'locked', 'locked server');
expect(claude_edit({ target: '@shared' }) == 'locked', 'locked against auto selection');
expect(claude_edit({ strict: false }) == 'locked', 'locked Kill switch');
expect(claude_edit({ enabled: false }) == 'locked', 'locked rule');
const lost = cursor();
lost.set(conf, 'profile', 'dx_claude', '_blackhole');
lost.commit(conf);
expect(claude_edit({ target: '_blackhole' }) == 'valid' && claude_edit({ target: 'other' }) == 'locked',
	'lost locked server stays closed');
expect(lock({ locked: true, expected: '_blackhole' }) == 'conflict' &&
	lock({ locked: false, expected: '_blackhole' }) == 'done' && claude_edit({ target: 'other' }) == 'valid', 'unlock');
const viaproxy = cursor();
mocknode(viaproxy, 'proxy3', 'Local', 'proxy', '19998');
viaproxy.set(conf, 'profile', 'dx_claude', 'proxy3');
viaproxy.commit(conf);
expect(lock({ locked: true, expected: 'proxy3' }) == 'done', 'lock a proxy');
const lockedProxy = settings.proxy_public(cursor().get_all(conf, 'proxy3'));
const proxyEdit = { id: 'proxy3', revision: lockedProxy.revision, name: 'Renamed', kind: 'socks5',
	host: '127.0.0.1', port: 19998, auth: 'none' };
expect(settings.save_proxy(cursor(), proxyEdit).state == 'valid', 'locked proxy can be renamed');
expect(settings.save_proxy(cursor(), { ...proxyEdit, port: 19999 }).state == 'locked', 'locked proxy keeps its address');
expect(settings.restore_passwall(snapshot), 'restore after lock tests');

// A background check with a damaged configuration must leave the Kill switch closed.
const emptyCtx = { get: () => null, get_all: () => null, changes: () => ({}) };
writefile(nftfile, 'closed');
expect(protection(emptyCtx, null, true) && readfile(nftfile) == 'closed', 'background check keeps the Kill switch');
expect(save_rules('next') && readfile(nftfile) == 'next' && !access(nftfile + '.next'), 'replace the Kill switch rules');
unlink(nftfile);

// No fw4 in the chroot. Applying the new protection must restore the snapshot.
expect(perform('apply', {requested: 'rules', previous: original}).state == 'protection_failed' &&
	settings.passwall_snapshot() == original, 'failed protection restores previous config');
expect(settings.restore_passwall(snapshot), 'restore blocked test state');

// The guard of the Claude country. curl, nft and logger are stubs, the state files are real.
function stub(path, body) {
	writefile(path, '#!/bin/sh\n' + body + '\n');
	system('chmod 755 ' + path);
}
system('mkdir -p /proc/net /tmp/etc/passwall2/acl');
writefile('/proc/uptime', '1000.00 1.00\n');
writefile('/proc/net/tcp', '  sl  local_address rem_address   st\n   0: 0100007F:042E 00000000:0000 0A 0\n');
stub('/bin/logger', 'echo "$*" >/tmp/logged');
stub('/bin/nft', 'case "$1" in add) echo on >/tmp/closed;; flush) echo off >/tmp/closed;; *) exit 1;; esac');
stub('/bin/curl', 'case "$*" in *claude.ai*) read -r c </tmp/loc;; *anthropic*) read -r c </tmp/loc2;; ' +
	'*) [ -f /tmp/down ] && exit 7; echo x >>/tmp/sent; for f in /tmp/doxfie-guard/*.body; do read -r b <$f; echo "$b" >/tmp/last; done; echo "{\\"ok\\":true}"; exit 0;; esac\n' +
	'[ "$c" != none ] || exit 28; [ ! -f /tmp/ip ] || cat /tmp/ip; echo "loc=$c"');
let watched = 'one';
let strict = '1';
const servers = {
	one: { remarks: 'One', group: 'sub', add_mode: '2', address: 'a' }, two: { remarks: 'Two', group: 'sub', add_mode: '2', address: 'b' },
	auto: { protocol: '_balancing' }
};
const guardCtx = { get: (config, section, option) => option == 'enabled' ? '1' : null, get_all: (config, id) => servers[id] };
const guardProfile = () => ({ type: 'Xray', protocol: '_shunt', dx_claude: watched, dx_claude_dof_strict: strict });
const guardView = () => guard.view(guardCtx, guardProfile);
function country(first, second) {
	writefile('/tmp/loc', first + '\n');
	writefile('/tmp/loc2', (second ?? first) + '\n');
	guard.run(guardCtx, guardProfile(), true);
	return guardView().state;
}
const messages = () => length(split(readfile('/tmp/sent') ?? '', '\n')) - 1;
const closed = () => trim(readfile('/tmp/closed') ?? '') == 'on';
const generation = n => writefile('/tmp/etc/passwall2/acl/acl_default.json', '') != null && system('touch -d @' + (1700000000 + n) + ' /tmp/etc/passwall2/acl/acl_default.json') == 0;
generation(1);
expect(guard.enabled(guardProfile()) && country('KZ') == 'ok' && country('NL') == 'alarm' && closed() && !messages(), 'the Kill switch keeps the country without Telegram');
expect(guard.reset() && !closed() && !access('/etc/doxfie-guard.json'), 'nothing is left without the Kill switch and Telegram');
strict = null;
expect(!guard.enabled(guardProfile()) && country('NL') == 'off' && !closed(), 'no country check without the Kill switch');
strict = '1';
expect(guard.connect('abc').state == 'invalid' && guard.connect('12345:x"y').state == 'invalid', 'reject a broken bot token');
const startMessage = (text, kind) => ({ message: { text, chat: { id: 5, type: kind }, from: { first_name: 'A' } } });
expect(!guard.recipient([startMessage('/start', 'private'), startMessage('/start other', 'private'), startMessage('/start code', 'group')], 'code') &&
	guard.recipient([startMessage('/start code', 'private')], 'code').chat == 5, 'only the link from the panel sets the recipient');
writefile('/etc/doxfie-guard.json', '{"bot":{"token":"secret","name":"b","chat":5,"user":"A"}}');
expect(country('KZ') == 'ok' && guardView().country == 'Казахстан' && !messages(), 'remember the first country');
expect(index(sprintf('%J', guardView()), 'secret') < 0, 'the bot token stays on the router');
expect(country('NL', 'KZ') == 'ok' && !closed(), 'a second address can clear a false alarm');
expect(country('NL') == 'alarm' && closed() && messages() == 1, 'another country closes Claude');
expect(index(readfile('/tmp/last'), '🇰🇿 Казахстан → 🇳🇱 Нидерланды') > 0 && index(readfile('/tmp/last'), '"parse_mode": "HTML"') > 0, 'the alarm names both countries');
expect(country('NL') == 'alarm' && messages() == 1, 'one message per alarm');
expect(index(readfile('/tmp/last'), '\\nIP') < 0, 'no address line without an address');
expect(country('T1') == 'alarm' && guardView().alarm.country == 'сеть Tor' && country('CR') == 'alarm' && guardView().alarm.country == 'Коста-Рика', 'Tor and rare countries');
expect(country('none') == 'alarm' && closed(), 'no answer does not open Claude');
expect(!guard.allow('DE') && country('KZ') == 'ok' && !closed() && messages() == 2, 'the return opens Claude');
expect(country('NL', 'none') == 'alarm' && guard.allow('NL') && !closed() && guardView().country == 'Нидерланды', 'allow the new country');
expect(country('none') == 'ok' && messages() == 3, 'a single timeout is not shown');
writefile('/proc/uptime', '1301.00 1.00\n');
expect(country('none') == 'silent' && !closed() && messages() == 4, 'five minutes without an answer');
expect(country('none') == 'silent' && country('NL') == 'ok' && messages() == 5, 'the check works again');
writefile('/tmp/down', '');
expect(country('PL') == 'alarm' && messages() == 5, 'Telegram is not available');
unlink('/tmp/down');
expect(country('PL') == 'alarm' && messages() == 6, 'deliver the message later');
watched = 'two';
expect(country('PL') == 'alarm', 'the previous server works until PassWall2 rebuilds the configuration');
generation(2);
expect(country('PL') == 'ok' && !closed() && guardView().country == 'Польша' && messages() == 6, 'remember the country of a new server');
watched = 'auto';
expect(country('US') == 'ok' && guardView().auto && !guardView().country && !closed(), 'nothing to watch in auto selection');
watched = 'two';
expect(country('PL') == 'ok' && country('US') == 'alarm' && guard.disconnect() && country('US') == 'alarm' && closed() &&
	guardView().bot.state == 'off', 'the Kill switch works after Telegram is disconnected');
watched = '_blackhole';
expect(country('US') == 'blocked', 'the server is gone from the subscription');
watched = 'two';
expect(country('PL') == 'ok', 'watch again');
strict = null;
expect(country('US') == 'off' && !closed() && !access('/etc/doxfie-guard.json'), 'switched off outside the panel');

// The messages and the log show the address before and after the change.
strict = '1';
const from = (ip, first, second) => {
	writefile('/tmp/ip', 'ip=' + ip + '\n');
	return country(first, second);
};
const told = text => index(readfile('/tmp/last'), text) > 0;
const logged = text => index(readfile('/tmp/logged'), text) > 0;
writefile('/etc/doxfie-guard.json', '{"bot":{"token":"secret","name":"b","chat":5,"user":"A"}}');
expect(from('192.0.2.1', 'KZ') == 'ok' && from('192.0.2.2', 'KZ') == 'ok' && from('198.51.100.7', 'US') == 'alarm' &&
	told('IP <code>192.0.2.2</code> → <code>198.51.100.7</code>') && logged('US, IP 192.0.2.2 → 198.51.100.7'), 'the alarm shows both addresses');
expect(from('2001:db8::1', 'KZ') == 'ok' && told('IP <code>198.51.100.7</code> → <code>2001:db8::1</code>') &&
	logged('KZ, IP 198.51.100.7 → 2001:db8::1'), 'the return shows both addresses');
expect(from('2001:db8::1', 'US') == 'alarm' && told('IP <code>2001:db8::1</code> (не изменился)'), 'the country changed but the address did not');
expect(from("1'; touch /tmp/bad; '", 'KZ') == 'ok' && !told('IP') && !access('/tmp/bad'), 'ignore a broken address');
unlink('/tmp/ip');
strict = null;
expect(country('US') == 'off', 'switched off again');

// The shield changes only its own options and keeps the lock.
const shieldCtx = cursor();
const shieldProfile = settings.active_profile(shieldCtx);
const shieldOther = sprintf('%J', filter(keys(shieldProfile), key => !match(key, /^(dx_claude_dof_|\.)/)));
expect(settings.claude_protection(shieldCtx, shieldProfile, true) &&
	settings.active_profile(cursor()).dx_claude_dof_strict == '1', 'the shield saves the Kill switch');
expect(settings.claude_protection(cursor(), settings.active_profile(cursor()), false) &&
	!settings.active_profile(cursor()).dx_claude_dof_strict &&
	sprintf('%J', filter(keys(settings.active_profile(cursor())), key => !match(key, /^(dx_claude_dof_|\.)/))) == shieldOther,
	'the shield keeps the other settings');

// Domain capture reads names from DNS queries and from TLS ClientHello messages.
import * as capture from 'doxfie.capture';
{
	const be = (value, size) => {
		let out = '';
		for (let i = size - 1; i >= 0; i--)
			out += chr((value >> (i * 8)) & 255);
		return out;
	};
	const fill = count => { let out = ''; for (let i = 0; i < count; i++) out += chr(0); return out; };
	const mac = hexdec('020000000001') + hexdec('02de00000003');
	const ip4 = (protocol, body) => mac + be(0x0800, 2) + chr(0x45, 0) + be(20 + length(body), 2) + fill(4) +
		chr(64, protocol, 0, 0, 192, 168, 1, 21, 192, 0, 2, 1) + body;
	const ip6 = (protocol, body) => mac + be(0x86dd, 2) + chr(0x60, 0, 0, 0) + be(length(body), 2) + chr(protocol, 64) + fill(32) + body;
	const tcp = (sequence, body) => be(50000, 2) + be(443, 2) + be(sequence, 4) + fill(4) + chr(0x50, 0x18) + fill(6) + body;
	const dns = name => {
		let body = be(50001, 2) + be(53, 2) + fill(4) + fill(12);
		for (let label in split(name, '.'))
			body += chr(length(label)) + label;
		return body + chr(0, 0, 1, 0, 1);
	};
	const hello = (name, padding) => {
		const sni = be(0, 2) + be(length(name) + 5, 2) + be(length(name) + 3, 2) + chr(0) + be(length(name), 2) + name;
		const ext = be(21, 2) + be(padding, 2) + fill(padding) + sni;
		const body = be(0x0303, 2) + fill(32) + chr(0) + be(2, 2) + be(0x1301, 2) + chr(1, 0) + be(length(ext), 2) + ext;
		return chr(22, 3, 1) + be(length(body) + 4, 2) + chr(1) + be(length(body), 3) + body;
	};
	const name = (frame, waiting) => capture.packet_name(frame, waiting ?? {}, 0);
	expect(name(ip4(17, dns('Www.Example.com'))) == 'www.example.com', 'capture: DNS IPv4');
	expect(name(ip6(17, dns('example.com'))) == 'example.com', 'capture: DNS IPv6');
	expect(name(ip4(6, tcp(1, hello('tv.example.com', 10)))) == 'tv.example.com', 'capture: TLS IPv4');
	expect(name(ip6(6, tcp(1, hello('tv.example.com', 10)))) == 'tv.example.com', 'capture: TLS IPv6');
	const long = hello('split.example.com', 1700);
	const waiting = {};
	expect(name(ip4(6, tcp(4294967000, substr(long, 0, 1400))), waiting) == null && length(waiting) == 1, 'capture: first part waits');
	expect(name(ip4(6, tcp(5, 'other data')), waiting) == null && length(waiting) == 1, 'capture: unrelated part ignored');
	expect(name(ip4(6, tcp(1104, substr(long, 1400))), waiting) == 'split.example.com' && !length(waiting), 'capture: parts joined across sequence wrap');
	for (let size in [0, 13, 20, 40, 60, 70, 90])
		name(substr(ip4(6, tcp(1, hello('tv.example.com', 10))), 0, size));
	expect(name(ip4(17, be(1, 2) + be(53, 2) + fill(16) + chr(200))) == null, 'capture: broken DNS ignored');
	expect(capture.host_name('bad_name.example.com') == null && capture.host_name('printer.lan') == null &&
		capture.host_name('1.168.192.in-addr.arpa') == null && capture.host_name('ok.example.com') == 'ok.example.com', 'capture: only public names');
	for (let item in [['a.b.example.com', 'example.com'], ['example.com', 'example.com'], ['www.bbc.co.uk', 'bbc.co.uk'],
		['bbc.co.uk', 'bbc.co.uk'], ['d1.x.cloudfront.net', 'x.cloudfront.net'], ['cloudfront.net', 'cloudfront.net'], ['a.t.me', 't.me']])
		expect(capture.base_domain(item[0]) == item[1], 'capture: base of ' + item[0]);
	const none = { get: () => null, foreach: () => null, get_all: () => ({}) };
	for (let macs in [null, 'aa:bb:cc:dd:ee:ff', [], [null], ['x;reboot'], ['aa:bb:cc:dd:ee:ff'], [1, 2, 3, 4, 5, 6, 7, 8, 9]])
		expect(capture.chosen_devices(none, macs) == null, 'capture: devices refused ' + sprintf('%J', macs));
}
