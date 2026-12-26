'use strict';
'require baseclass';
'require dom';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.proxies as dxProxies';
'require doxfie.api as dxApi';

const { buttonControl, statusTransition, confirmDialog, row, emptyList, actionRow, checkDescription, section, latencyValue } = dxComponents;
const { bridgeName, bridgeFlag } = dxRouting;
const { personalProxies, connectionSettings } = dxProxies;
const { pollOperation, pingNode, operationMessages } = dxApi;

const phases = {
	probe: 'Проверяем сервер…',
	switch: 'Меняем DNS…',
	verify: 'Проверяем DNS…',
	restore: 'Возвращаем DNS…'
};
const dnsDescription = 'Полное время DNS-запроса через каждый сервер';

function dnsStatus(ui, hint) {
	const status = E('span', { role: 'status', 'data-dns-hint': '' },
		statusTransition(hint.from, hint.text));
	hint.from = null;
	if (hint.id && ui.pending('dns_change')) {
		ui.dnsProgress = phase => {
			if (!phases[phase] || phases[phase] === hint.text) return;
			status.replaceChildren(statusTransition(hint.text, phases[phase]));
			hint.text = phases[phase];
		};
	}
	return status;
}

function runDns(ui, action, data, success) {
	if (ui.busy) return;
	const change = action === 'dns_change';
	ui.setError(change ? 'dns_check' : 'dns_change');
	if (!change) ui.dns = null;
	clearTimeout(ui.dnsTimer);
	const hint = ui.dnsHint = { id: data.id, from: change ? '' : dnsDescription,
		text: change ? phases.probe : 'Проверяем DNS-серверы…' };
	return ui.run(action, data, '', {
		refresh: change,
		settle(reply) {
			ui.dnsProgress = null;
			const ok = reply.state === 'done' && (change ? ui.data.management?.dns?.current === data.id :
				ui.data.management.dns.providers.every(p => reply.dns?.[p.id]?.state === 'ok'));
			if (!ok) {
				ui.dnsHint = null;
				return;
			}
			hint.from = hint.text;
			hint.text = success;
			ui.dnsTimer = setTimeout(() => {
				ui.dnsHint = null;
				const status = ui.panel.querySelector('[data-dns-hint]');
				if (status) {
					status.removeAttribute('data-dns-hint');
					status.replaceChildren(statusTransition(success, change ? '' : dnsDescription));
				}
			}, 4000);
		}
	});
}

async function chooseDns(ui, dns, id) {
	const name = dns.providers.find(p => p.id === id)?.name;
	const migrate = id === dns.current && dns.legacy;
	const title = migrate ? 'Обновить адрес Cloudflare?' : 'Выбрать ' + name + '?';
	const note = {
		quad9: 'Quad9 блокирует вредоносные сайты. ',
		adguard: 'AdGuard блокирует рекламу. '
	};
	const text = migrate ? 'Роутер будет подключаться к Cloudflare по IP, даже если имя сервера не удается определить' :
		(note[id] || '') + 'Смена DNS для сайтов без VPN обычно занимает до 25 секунд';
	if (!await confirmDialog({ title, text, confirm: migrate ? 'Обновить' : 'Выбрать' }))
		return;
	const data = { id, revision: dns.revision };
	const change = () => runDns(ui, 'dns_change', data, 'DNS работает');
	const reply = await change();
	if (reply?.state === 'preview' && reply.tax && await confirmDialog({
		title: 'Сменить DNS и для сайтов налоговой?',
		text: 'Google не отвечает. Для сайтов налоговой тоже будет использоваться ' + name,
		confirm: 'Сменить'
	})) {
		data.include_tax = true;
		await change();
	}
}

function dnsCard(ui, checking) {
	const dns = ui.data.management?.dns;
	if (!dns?.providers) return [];
	const disabled = ui.busy || !L.hasViewPermission();
	const testing = ui.pending('dns_check');
	const check = ui.action('dns_check', 'Проверить', () =>
		runDns(ui, 'dns_check', {}, 'Все DNS-серверы успешно прошли проверку'), disabled, 'Проверяем…');
	const hint = ui.dnsHint;
	// Keep the full summary's line count while shorter messages are visible.
	const summary = hint && !hint.id ? E('span', { class: 'dx-check-swap dx-dns-summary' }, [
		E('span', { 'aria-hidden': 'true' }, dnsDescription), dnsStatus(ui, hint)
	]) : dnsDescription;
	const rows = [actionRow(summary, check)];
	for (const p of dns.providers) {
		const selected = p.id === dns.current;
		const active = hint?.id === p.id;
		const value = active ? dnsStatus(ui, hint) : latencyValue();
		if (!active) updateLatency(value, ui.dns?.[p.id], testing);
		const label = E('span', { class: 'dx-label' }, p.name);
		const mark = E('span', { class: 'dx-step-check dx-good', 'aria-hidden': 'true' });
		if (selected && active && !ui.pending('dns_change'))
			mark.classList.add('dx-check-incoming');
		label.append(mark);
		const same = selected && !dns.legacy;
		rows.push(buttonControl([label, E('span', { class: 'dx-value' }, value)], () => chooseDns(ui, dns, p.id),
			disabled || !!dns.reason || same, 'dx-row dx-link-row', {
				id: 'dx-dns-' + p.id,
				'aria-pressed': String(selected)
			}));
	}
	if (dns.reason) {
		const messages = {
			config: 'Текущая конфигурация DNS не поддерживает смену сервера. Доступна только проверка',
			unsaved: 'В LuCI есть несохраненные изменения. Примени или отмени их и обнови страницу',
			path: 'Не удалось определить путь DNS. Проверь, запущен ли VPN',
			recovery: 'Смена DNS не завершена. Проверь состояние DNS на роутере'
		};
		rows.push(emptyList(messages[dns.reason] || messages.config));
	}
	rows.push(...ui.errors('dns_check'), ...ui.errors('dns_change'));
	const card = section('DNS-серверы для прямых подключений', rows);
	card.dataset.dnsCard = '';
	card.inert = checking;
	return [card];
}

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
		nodeRows.unshift(actionRow(checkDescription('Время HTTPS-запроса через каждый сервер',
			'Полное время HTTPS-запроса к Google через каждый сервер'), pingButton));
	else
		nodeRows.push(emptyList('В подписке пока нет серверов'));
	nodeRows.push(E('div', { class: 'dx-server-ping-error' }, ui.errors('server_ping')));
	return [
		section('Серверы из подписки', nodeRows),
		...dnsCard(ui, checking),
		personalProxies(data, busy, ui),
		...(data.xray ? [connectionSettings(data, busy, ui)] : [])
	];
}

function updateLatency(value, result, checking) {
	const ok = result?.state === 'ok' && Number.isFinite(result.ms);
	const error = !result || ok ? '' : ['timeout', 'error'].includes(result.state) ? 'Нет ответа' :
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
			ui.redraw(() => dom.content(container, ui.errors('server_ping')));
	};
	async function checkServers() {
		if (checking || ui.busy)
			return;
		checking = true;
		ui.panel.querySelector('[data-dns-card]')?.setAttribute('inert', '');
		setPingError();
		results.clear();
		const total = ui.data.nodes.length;
		pingButton.setPending(true);
		syncPingRows();
		const useResults = reply => {
			for (const [id, result] of Object.entries(reply.results ?? {}))
				results.set(id, result);
			syncPingRows();
		};

		try {
			const reply = await pollOperation(await pingNode(''), total * 20 + 15, {
				action: 'server_ping', progress: useResults
			});
			if (reply.state !== 'done')
				setPingError(operationMessages[reply.state] ?? 'Не удалось завершить проверку серверов');
		} catch {
			setPingError('Не удалось получить результаты проверки');
		} finally {
			checking = false;
			pingButton.setPending(false);
			ui.panel.querySelector('[data-dns-card]')?.removeAttribute('inert');
			syncPingRows();
		}
	}

	return () => {
		pingButton.disabled = ui.busy;
		return servers(ui, pingButton, results, checking);
	};
}

return baseclass.extend({ createServersPage });
