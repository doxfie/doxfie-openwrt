'use strict';
'require baseclass';

const proxyTypes = [['http', 'HTTP'], ['https', 'HTTPS'], ['socks5', 'SOCKS5']];
const proxyTypeName = Object.fromEntries(proxyTypes);

const passwall = L.url('admin', 'services', 'passwall2');
const assets = L.resource('doxfie');
const sharedRoute = '@shared';
const autoRouteIcon = assets + '/route.svg';
const sitesAndServicesLabel = 'Сайты и сервисы';

function bridgeName(node) {
	return node.name.replace(/^[\u{1f1e6}-\u{1f1ff}]{2}\s*/u, '')
		.replace(/\s*\[RU-bridge\]/g, ' · мост').trim() || node.name;
}

const countries = {
	'Финляндия': 'FI', 'Германия': 'DE', 'Польша': 'PL',
	'Нидерланды': 'NL', 'Австрия': 'AT', 'США': 'US', 'Казахстан': 'KZ', 'Россия': 'RU'
};

function flagUrl(label) {
	const country = Object.keys(countries).find(name => label.includes(name));
	return country ? `${assets}/flags/${countries[country]}.svg` : null;
}

function bridgeFlag(node) {
	const src = flagUrl(bridgeName(node));
	return src ? E('img', { class: 'dx-flag', src, alt: '' }) : null;
}

function modeLabel(data) {
	switch (data.mode) {
	case 'auto': return 'Автовыбор';
	case 'rules': return 'По правилам';
	case 'manual': {
		const selected = data.nodes.find(node => node.id === data.selected);
		return selected ? bridgeName(selected) : 'Ручной выбор';
	}
	default: return 'Не выбран';
	}
}

function serverOptions(nodes) {
	const servers = [], bridges = [];
	for (const node of nodes) {
		const name = bridgeName(node);
		const bridge = name.endsWith(' · мост');
		(bridge ? bridges : servers).push([node.id, name, {
			group: bridge ? 'Мосты' : 'Серверы из подписки', flag: flagUrl(name)
		}]);
	}
	return [...servers, ...bridges];
}

function defaultTarget(data) {
	return data.shunt?.shared?.auto_available ? sharedRoute : data.nodes.length === 1 ? data.nodes[0].id : '';
}

function siteChoices(data, sharedAvailable, current) {
	const special = { _blackhole: 'Доступ закрыт', _direct: 'Напрямую', _default: 'Маршрут PassWall2' };
	return [
		...(Object.hasOwn(special, current) ? [[current, special[current]]] : []),
		...(sharedAvailable ? [[sharedRoute, 'Автовыбор', { icon: autoRouteIcon }]] : []),
		...serverOptions(data.nodes),
		...(data.proxies ?? []).map(proxy => [proxy.id, 'Прокси · ' + proxy.name + ' · ' + proxyTypeName[proxy.kind], { group: 'Личные прокси' }])
	];
}

function routeLabel(route) {
	switch (route.kind) {
	case 'direct': return 'Напрямую';
	case 'blocked': return 'Заблокировано';
	case 'default': return 'По умолчанию';
	case 'auto': return 'Автовыбор';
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
	sharedRoute, autoRouteIcon, siteChoices, needsProtectionCheck, passwall, routeLabel, modeLabel,
	sitesAndServicesLabel, bridgeName, bridgeFlag, assets, defaultTarget, proxyTypes, proxyTypeName
});
