'use strict';
'require baseclass';

const proxyTypes = [['http', 'HTTP'], ['https', 'HTTPS'], ['socks5', 'SOCKS5']];
const proxyTypeName = Object.fromEntries(proxyTypes);

const passwall = L.url('admin', 'services', 'passwall2');
const assets = L.resource('doxfie');
const sharedRoute = '@shared';
const defaultServerLabel = 'Сервер по умолчанию';
const sitesAndServicesLabel = 'Сайты и сервисы';

function bridgeName(node) {
	return node.name.replace(/^[\u{1f1e6}-\u{1f1ff}]{2}\s*/u, '')
		.replace(/\s*\[RU-bridge\]/g, ' · мост').trim() || node.name;
}

function modeLabel(data) {
	switch (data.mode) {
	case 'auto': return 'Авто';
	case 'rules': return 'По правилам';
	case 'manual': {
		const selected = data.nodes.find(node => node.id === data.selected);
		return selected ? bridgeName(selected) : 'Ручной выбор';
	}
	default: return 'Не выбран';
	}
}

function serverOptions(nodes) {
	return nodes.map(node => [node.id, bridgeName(node)]);
}

function validServer(choice, nodes, fallbacks = choice?.auto_fallbacks) {
	return !!choice && nodes.some(node => node.id === choice.target) &&
		(choice.mode === 'manual' || (choice.mode === 'auto' && fallbacks?.includes(choice.target)));
}

function fallbackTarget(ids, target) {
	return ids.includes(target) ? target : ids[0];
}

function siteChoices(data, sharedAvailable, sharedLabel = defaultServerLabel) {
	return [
		...(sharedAvailable ? [[sharedRoute, sharedLabel]] : []),
		...serverOptions(data.nodes),
		...(data.proxies ?? []).map(proxy => [proxy.id, proxy.name + ' · ' + proxyTypeName[proxy.kind]])
	];
}

function routeLabel(route) {
	switch (route.kind) {
	case 'direct': return 'Напрямую';
	case 'blocked': return 'Заблокировано';
	case 'default': return 'По умолчанию';
	case 'auto': return 'Авто';
	case 'node': return bridgeName({ name: route.name });
	case 'missing': return 'Сервер отсутствует';
	default: return 'Не используется';
	}
}

function needsProtectionCheck(data) {
	return !!data.management && !data.management.strict &&
		data.management.presets.some(preset => preset.strict && preset.enabled);
}

return baseclass.extend({
	sharedRoute, siteChoices, needsProtectionCheck, passwall, routeLabel, modeLabel,
	sitesAndServicesLabel, bridgeName, assets, serverOptions, validServer, fallbackTarget,
	defaultServerLabel, proxyTypes, proxyTypeName
});
