'use strict';
'require baseclass';
'require dom';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.proxies as dxProxies';
'require doxfie.api as dxApi';

const { row, actionRow, section, latencyValue } = dxComponents;
const { bridgeName, assets } = dxRouting;
const { personalProxies, connectionSettings } = dxProxies;
const { pollOperation, pingNode, operationMessages } = dxApi;

function servers(ui, pingButton, results, checking) {
	const { data, busy } = ui;
	const nodes = data.nodes;
	const nodeRows = nodes.map(node => {
		const name = bridgeName(node);
		const label = E('span', { class: 'dx-server-name' }, name.replace(/ · мост$/, ''));
		if (name.endsWith(' · мост'))
			label.append(E('span', { class: 'dx-bridge' }, 'Мост'));
		if (data.mode === 'manual' && node.id === data.selected)
			label.append(' · выбран');
		const latency = latencyValue();
		latency.dataset.serverId = node.id;
		updateLatency(latency, results.get(node.id), checking);
		return row(label, latency, bridgeFlag(node));
	});
	if (nodes.length)
		nodeRows.unshift(actionRow('Проверяет доступность серверов и показывает время ответа', pingButton));
	else
		nodeRows.push(row('В подписке пока нет серверов', ''));
	nodeRows.push(E('div', { class: 'dx-server-ping-error' }, ui.errors('server_ping')));
	return [
		section('Серверы из подписки', nodeRows),
		...(data.xray ? [connectionSettings(data, busy, ui)] : []),
		personalProxies(data, busy, ui)
	];
}

const countries = {
	'Финляндия': 'FI', 'Германия': 'DE', 'Польша': 'PL',
	'Нидерланды': 'NL', 'Австрия': 'AT', 'США': 'US'
};

function bridgeFlag(node) {
	const country = Object.keys(countries).find(name => bridgeName(node).includes(name));
	return country ? E('img', { class: 'dx-flag', src: `${assets}/flags/${countries[country]}.svg`, alt: '' }) : null;
}

function updateLatency(value, result, checking) {
	const ok = result?.state === 'ok' && Number.isFinite(result.ms);
	const error = !result || ok ? '' : result.state === 'timeout' ? 'Нет ответа' :
		result.state === 'http_error' ? 'HTTP ' + result.code : 'Нет замера';
	value.update({ ms: ok ? result.ms : null, error, waiting: checking && !result });
}

function createServersPage(ui) {
	let checking = false;
	const results = new Map();

	const pingButton = ui.action('server_ping', 'Проверить', checkServers, false, 'Проверяем…');

	const syncPingRows = () => {
		for (const value of ui.panel.querySelectorAll('.dx-latency[data-server-id]')) {
			updateLatency(value, results.get(value.dataset.serverId), checking);
		}
	};
	const setPingError = message => {
		ui.setError('server_ping', message);
		const container = ui.panel.querySelector('.dx-server-ping-error');
		if (container)
			dom.content(container, ui.errors('server_ping'));
	};
	async function checkServers() {
		if (checking)
			return;
		checking = true;
		setPingError();
		results.clear();
		const total = ui.data.nodes.length;
		pingButton.setPending(true);
		syncPingRows();
		const useResults = reply => {
			for (const [id, result] of Object.entries(reply.results ?? {}))
				results.set(id, result);
			if (results.size) {
				pingButton.setPending(true, `${results.size} / ${total}`);
				pingButton.setAttribute('aria-label', `Проверено серверов: ${results.size} из ${total}`);
			}
			syncPingRows();
		};

		try {
			const reply = await pollOperation(await pingNode(''), total * 14 + 15, {
				action: 'server_ping', progress: useResults
			});
			if (reply.state !== 'done')
				setPingError(operationMessages[reply.state] ?? 'Не удалось завершить проверку серверов');
		} catch {
			setPingError('Не удалось получить результаты проверки');
		} finally {
			checking = false;
			pingButton.removeAttribute('aria-label');
			pingButton.setPending(false);
			syncPingRows();
		}
	}

	return () => servers(ui, pingButton, results, checking);
}

return baseclass.extend({ createServersPage });
