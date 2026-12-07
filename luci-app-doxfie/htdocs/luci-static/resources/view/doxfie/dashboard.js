'use strict';
'require view';
'require rpc';
'require dom';

const overview = rpc.declare({
	object: 'luci.doxfie',
	method: 'overview',
	reject: true
});

const pingNode = rpc.declare({
	object: 'luci.doxfie',
	method: 'ping',
	params: ['id'],
	reject: true
});

const applyRoutes = rpc.declare({
	object: 'luci.doxfie',
	method: 'apply_routes',
	params: ['profile', 'changes', 'shared', 'expected_shared', 'preferences'],
	reject: true
});

const applyState = rpc.declare({
	object: 'luci.doxfie',
	method: 'apply_state',
	reject: true
});

const manage = rpc.declare({ object: 'luci.doxfie', method: 'manage', params: ['action', 'data'], reject: true });
const operation = rpc.declare({ object: 'luci.doxfie', method: 'operation', reject: true });
const readLogs = rpc.declare({ object: 'luci.doxfie', method: 'logs', params: ['only_errors'], reject: true });

const operationMessages = {
	busy: 'На роутере уже выполняется операция',
	failed: 'Операция не завершилась',
	conflict: 'Настройки изменились. Обнови страницу перед повторной попыткой',
	invalid: 'Проверь выбранные параметры',
	invalid_url: 'Нужна ссылка подписки https://sub.doxfie.top/…',
	subscription_failed: 'Подписка не открылась или в ней нет серверов DoxfieVPN',
	preview_expired: 'Срок проверки ссылки истек. Проверь ее еще раз',
	choose_shared: 'Сначала выбери и сохрани общий сервер на вкладке «Серверы»',
	protection_failed: 'Защиту не удалось применить. Проверь firewall4 и dnsmasq-full',
	restart_failed: 'Настройки сохранены. Проверь перезапуск PassWall2',
	invalid_backup: 'Файл не похож на резервную копию PassWall2',
	preset_unavailable: 'Файл пресетов в репозитории недоступен',
	preset_invalid: 'Формат файла пресетов не поддерживается',
	proxy_in_use: 'Прокси используется. Сначала убери его из указанных маршрутов',
	proxy_dns_failed: 'Не удалось разрешить адрес прокси',
	unknown: 'Не удалось подтвердить результат операции'
};

const proxyTypes = [['http', 'HTTP'], ['https', 'HTTPS'], ['socks5', 'SOCKS5']];
const proxyTypeName = Object.fromEntries(proxyTypes);

function actionButton(title, callback, disabled, kind = 'dx-retry') {
	const button = E('button', { type: 'button', class: kind }, title);
	button.disabled = !!disabled;
	button.addEventListener('click', callback);
	return button;
}

// Replaces window.confirm: resolves true on confirm, false on cancel, Escape or a click outside.
function confirmDialog({ title, text, confirm, danger }) {
	return new Promise(resolve => {
		const previous = document.activeElement;
		const cancelButton = E('button', { type: 'button', class: 'dx-modal-button' }, 'Отмена');
		const okButton = E('button', {
			type: 'button', class: 'dx-modal-button ' + (danger ? 'dx-modal-danger' : 'dx-modal-primary')
		}, confirm);
		const box = E('div', {
			class: 'dx-modal-box', role: 'alertdialog', 'aria-modal': 'true',
			'aria-labelledby': 'dx-modal-title', ...(text ? { 'aria-describedby': 'dx-modal-text' } : {})
		}, [
			E('h2', { id: 'dx-modal-title', class: 'dx-modal-title' }, title),
			...(text ? [E('p', { id: 'dx-modal-text', class: 'dx-modal-text' }, text)] : []),
			E('div', { class: 'dx-modal-actions' }, [cancelButton, okButton])
		]);
		const overlay = E('div', { class: 'dx-modal' }, [box]);
		let closed = false;
		let removed = false;
		const onKey = event => {
			if (event.key === 'Escape') {
				event.preventDefault();
				close(false);
			} else if (event.key === 'Tab') {
				// Keep keyboard focus inside the dialog.
				event.preventDefault();
				(document.activeElement === okButton ? cancelButton : okButton).focus();
			}
		};
		const close = result => {
			if (closed)
				return;
			closed = true;
			document.removeEventListener('keydown', onKey, true);
			overlay.classList.remove('dx-modal-open');
			const finish = () => {
				if (removed)
					return;
				removed = true;
				overlay.remove();
				previous?.focus?.();
				resolve(result);
			};
			if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
				finish();
			} else {
				overlay.addEventListener('transitionend', event => { if (event.target === overlay) finish(); });
				window.setTimeout(finish, 300);
			}
		};
		cancelButton.addEventListener('click', () => close(false));
		okButton.addEventListener('click', () => close(true));
		overlay.addEventListener('click', event => { if (event.target === overlay) close(false); });
		document.addEventListener('keydown', onKey, true);
		document.body.appendChild(overlay);
		void overlay.offsetWidth;
		overlay.classList.add('dx-modal-open');
		(danger ? cancelButton : okButton).focus();
	});
}

function control(label, values, selected, onChange, disabled, id, placeholder) {
	const options = values.map(([value, text]) => E('option', { value }, [text]));
	if (placeholder && !values.some(([value]) => value === selected))
		options.unshift(E('option', { value: '', disabled: '' }, [placeholder]));
	const select = E('select', { id, class: 'dx-route-select' }, options);
	select.value = selected;
	select.disabled = !!disabled;
	select.addEventListener('change', () => onChange(select.value));
	return [E('label', { class: 'dx-label', for: id }, [label]), select];
}

function checkbox(label, enabled, onChange, disabled, id) {
	const input = E('input', { type: 'checkbox', id, class: 'dx-checkbox' });
	input.checked = !!enabled;
	input.disabled = !!disabled;
	input.addEventListener('change', () => onChange(input.checked, input));
	return [E('label', { class: 'dx-label', for: id }, [label]), input];
}

function switchRow(label, enabled, onChange, disabled, id, pending = false) {
	return E('div', { class: 'dx-row', 'aria-busy': String(pending) },
		checkbox(pending ? label + ' · Сохраняем…' : label, enabled, onChange, disabled, id));
}

function siteChoices(data, sharedAvailable) {
	return [
		...(sharedAvailable ? [[sharedRoute, 'Общий сервер']] : []),
		...data.nodes.map(node => [node.id, bridgeName(node)]),
		...(data.proxies ?? []).map(proxy => [proxy.id, proxy.name + ' · ' + proxyTypeName[proxy.kind]])
	];
}

function checkedServices(result) {
	const labels = {
		youtube: 'YouTube', telegram: 'Telegram', chatgpt: 'ChatGPT',
		instagram: 'Instagram', gosuslugi: 'Госуслуги'
	};
	return Object.entries(labels).map(([id, label]) => {
		const check = result?.[id];
		const status = !check ? '—' : check.ok && Number.isFinite(check.ms) ?
			(Math.round(check.ms) + ' мс') : check.code ? ('HTTP ' + check.code) : 'Нет ответа';
		return row(label, status, dot(check ? check.ok ? 'good' : 'bad' : 'neutral'));
	});
}

function subscriptionLinkRow(url, ui) {
	const input = E('input', {
		type: 'text', class: 'dx-input dx-sub-link', readonly: '',
		'aria-label': 'Ссылка подписки', autocomplete: 'off', spellcheck: 'false'
	});
	input.value = url;
	const status = E('span', { class: 'dx-sub-copy-status', role: 'status' });
	let timer;
	const copy = actionButton('', async () => {
		let copied = false;
		try {
			if (navigator.clipboard?.writeText) {
				await navigator.clipboard.writeText(url);
				copied = true;
			}
		} catch {}
		if (!input.isConnected)
			return;
		if (!copied) {
			input.focus({ preventScroll: true });
			input.select();
			input.setSelectionRange(0, url.length);
			try {
				copied = document.execCommand('copy');
			} catch {}
			if (!copied) {
				ui.notify('Ссылка выделена. Скопируй ее вручную.');
				return;
			}
			input.setSelectionRange(0, 0);
			copy.focus({ preventScroll: true });
		}
		window.clearTimeout(timer);
		copy.classList.add('dx-sub-copied');
		copy.title = 'Ссылка скопирована';
		status.textContent = copy.title;
		timer = window.setTimeout(() => {
			copy.classList.remove('dx-sub-copied');
			copy.title = 'Копировать ссылку';
			status.textContent = '';
		}, 2000);
	}, false, 'dx-retry dx-sub-copy');
	copy.dataset.dxAction = 'subscription_copy';
	copy.setAttribute('aria-label', 'Копировать ссылку подписки');
	copy.title = 'Копировать ссылку';
	return E('div', { class: 'dx-row dx-sub-link-row' }, [input, copy, status]);
}

function openSubscription(data, ui) {
	const current = data.management.subscription;
	const link = ui.subscriptionLink;
	const buttons = [];
	if (L.hasViewPermission()) {
		buttons.push(actionButton(data.has_subscription ? 'Изменить' : 'Добавить',
			() => { ui.subscriptionEditing = !ui.subscriptionEditing; ui.draw(); }, ui.busy));
		if (current.refreshable && data.has_subscription)
			buttons.push(ui.action('subscription_refresh', 'Обновить сейчас',
				() => ui.run('subscription_refresh', {}, 'Подписка обновлена'), ui.busy, 'Обновляем…'));
	}
	const rows = [
		link?.row ?? row('Ссылка', link?.loading ? 'Загружаем…' : data.has_subscription ? '••••••••••••' : 'Не настроена'),
		...ui.errors('subscription_link'),
		...(current.updated ? [row('Обновлена', new Date(current.updated * 1000).toLocaleString('ru-RU'))] : [])
	];
	if (buttons.length)
		rows.push(E('div', { class: 'dx-row dx-inline-actions' }, buttons));
	rows.push(...ui.errors('subscription_refresh'));
	if (ui.subscriptionEditing)
		rows.push(...subscriptionEditor(ui, false));
	return section('Подписка', rows);
}

function subscriptionEditor(ui, wizard) {
	const input = E('input', {
		class: 'dx-input', type: 'url', id: 'dx-sub-url',
		placeholder: 'https://sub.doxfie.top/…', autocomplete: 'off', spellcheck: 'false'
	});
	input.value = ui.subscriptionUrl;
	input.disabled = ui.busy;
	input.addEventListener('input', () => {
		ui.subscriptionUrl = input.value;
		if (ui.preview) {
			ui.preview = null;
			previewRows.hidden = true;
		}
	});
	const previewRows = E('div', { class: 'dx-sub-preview' });
	previewRows.hidden = !ui.preview;
	if (ui.preview) {
		previewRows.append(row('Найдено серверов', String(ui.preview.count)));
		for (const name of ui.preview.nodes)
			previewRows.append(row(bridgeName({ name }), '', bridgeFlag({ name })));
		previewRows.append(E('div', { class: 'dx-row' }, [ui.action('subscription_save', wizard ? 'Далее' : 'Сохранить подписку',
			() => ui.saveSubscription(wizard), ui.busy, 'Сохраняем…', 'dx-apply')]));
	}
	return [
		E('div', { class: 'dx-row dx-stacked' }, [
			E('label', { for: 'dx-sub-url' }, 'Ссылка подписки'), input,
			E('span', { class: 'dx-help' }, 'Роутер занимает одно устройство в подписке.')
		]),
		E('div', { class: 'dx-row' }, [
			ui.action('subscription_preview', 'Проверить ссылку', ui.previewSubscription, ui.busy, 'Проверяем…')
		]),
		...ui.errors('subscription_preview'),
		previewRows, ...ui.errors('subscription_save')
	];
}

function presetRows(data, ui, wizard) {
	const view = ui.configDraft ?? ui.configuration(wizard);
	const disabled = ui.busy || !L.hasViewPermission();
	const rows = [];
	for (const preset of view.presets) {
		const current = data.management.presets.find(entry => entry.id === preset.id);
		const id = preset.id;
		rows.push(E('div', { class: 'dx-row' }, [
			E('span', { class: 'dx-tile', 'aria-hidden': 'true' }, [current.icon]),
			...checkbox(current.name, preset.enabled, enabled => ui.editConfig(config => {
				const entry = config.presets.find(row => row.id === id);
				entry.enabled = enabled;
				if (enabled && !entry.target)
					entry.target = entry.strict ? '' : (wizard || data.shunt?.shared?.ready ? sharedRoute : '');
			}, wizard), disabled || !current.owned || (current.required && (wizard || current.enabled)), 'dx-p-' + id)
		]));
		if (!preset.enabled)
			continue;
		if (preset.strict && preset.target === '_blackhole')
			rows.push(row('Доступ закрыт', 'Выбери сервер', dot('bad')));
		const values = siteChoices(data, !preset.strict && (wizard || !!data.shunt?.shared?.ready));
		if (preset.target === '_blackhole')
			values.unshift(['_blackhole', 'Заблокировано']);
		rows.push(E('div', { class: 'dx-row dx-rule-detail' },
			control('Сервер для ' + current.name, values, preset.target,
				target => ui.editConfig(config => { config.presets.find(row => row.id === id).target = target; }, wizard),
				disabled || !current.owned, 'dx-p-target-' + id, 'Выбрать сервер')));
		if (current.protectable)
			rows.push(E('div', { class: 'dx-row dx-rule-detail' },
				checkbox('Не пускать напрямую — ' + current.name, preset.strict, strict => ui.editConfig(config => {
					const entry = config.presets.find(row => row.id === id);
					entry.strict = strict;
					if (strict && entry.target === sharedRoute)
						entry.target = '';
					if (!strict && entry.target === '_blackhole')
						entry.target = wizard || data.shunt?.shared?.ready ? sharedRoute : '';
				}, wizard), disabled || !current.owned, 'dx-p-strict-' + id)));
	}
	return rows;
}

function customRows(data, ui, wizard) {
	const view = ui.configDraft ?? ui.configuration(wizard);
	const disabled = ui.busy || !L.hasViewPermission() || !data.management.custom.owned;
	const input = E('input', { type: 'text', class: 'dx-input', placeholder: 'example.com', 'aria-label': 'Домен' });
	input.disabled = disabled;
	function insert() {
		const value = input.value.trim();
		try {
			const url = new URL(value.includes('://') ? value : 'https://' + value);
			const domain = url.hostname.toLowerCase().replace(/\.$/, '');
			if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
				!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(domain))
				throw new Error('domain');
			ui.editConfig(config => {
				if (!config.domains.includes(domain))
					config.domains.push(domain);
				if (!config.custom_target && (wizard || data.shunt?.shared?.ready))
					config.custom_target = sharedRoute;
			}, wizard);
		} catch {
			input.setCustomValidity('Введи домен или ссылку на сайт');
			input.reportValidity();
		}
	}
	input.addEventListener('input', () => input.setCustomValidity(''));
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter') {
			event.preventDefault();
			insert();
		}
	});
	const rows = [
		E('div', { class: 'dx-row' }, [input, actionButton('Добавить', insert, disabled)])
	];
	for (const domain of view.domains)
		rows.push(E('div', { class: 'dx-row' }, [
			E('span', { class: 'dx-label' }, [domain]), actionButton('Удалить', () => ui.editConfig(config => {
				config.domains = config.domains.filter(entry => entry !== domain);
			}, wizard), disabled)
		]));
	if (view.domains.length)
		rows.push(E('div', { class: 'dx-row' }, control('Сервер для своих сайтов',
			siteChoices(data, wizard || !!data.shunt?.shared?.ready), view.custom_target,
			target => ui.editConfig(config => { config.custom_target = target; }, wizard),
			disabled, 'dx-custom-target', 'Выбрать сервер')));
	return rows;
}

function panelUpdate(management, ui, disabled) {
	const update = management.update;
	if (!update)
		return [
			...(ui.panelChecked ? [E('p', { class: 'dx-update', role: 'status' }, 'Установлена последняя версия')] : []),
			...ui.errors('panel_update')
		];

	const details = E('details', {}, [
		E('summary', {}, 'Что изменится'),
		E('ul', {}, update.changes.map(change => E('li', {}, change)))
	]);
	details.open = ui.updateDetailsVersion === update.version;
	details.addEventListener('toggle', () => {
		if (details.isConnected)
			ui.updateDetailsVersion = details.open ? update.version : null;
	});
	return [E('div', { class: 'dx-update' }, [
		E('p', { class: 'dx-update-version', role: 'status' }, [
			E('strong', {}, 'Доступна новая версия DoxfieVPN ' + update.version),
			E('span', { class: 'dx-help' }, 'Установлена ' + management.versions.doxfie)
		]),
		...(update.changes.length ? [details] : []),
		E('div', {}, [ui.action('panel_update', 'Обновить', async () => {
			const reply = await ui.run('panel_update', { version: update.version }, '');
			if (reply?.state === 'done')
				window.location.reload();
		}, disabled, 'Обновляем…')]),
		...ui.errors('panel_update')
	])];
}

function serviceTab(data, ui) {
	const disabled = ui.busy || !L.hasViewPermission();
	const make = (label, action, message, pending, confirmation) =>
		ui.action(action, label, async () => {
			if (!confirmation || await confirmDialog(confirmation))
				ui.run(action, {}, message);
		}, disabled, pending, confirmation?.danger ? 'dx-retry dx-danger' : 'dx-retry');
	// The native file input is hidden; a button opens the file picker.
	const file = E('input', { type: 'file', accept: '.conf,.uci,.txt', hidden: '', tabindex: '-1', 'aria-hidden': 'true' });
	file.disabled = disabled;
	file.addEventListener('change', async () => {
		const selected = file.files[0];
		if (!selected)
			return;
		if (selected.size > 1048576) {
			file.value = '';
			ui.setError('restore', 'Файл больше 1 МБ, это не резервная копия Doxfie');
			ui.draw();
			return;
		}
		if (!await confirmDialog({
			title: 'Восстановить настройки из файла?',
			text: 'Текущие настройки VPN заменятся настройками из файла, VPN перезапустится.',
			confirm: 'Восстановить', danger: true
		})) {
			file.value = '';
			return;
		}
		try {
			const backup = await selected.text();
			await ui.run('restore', { backup }, 'Резервная копия восстановлена');
		} catch {
			ui.setError('restore', 'Не удалось прочитать файл резервной копии');
			ui.draw();
		} finally {
			file.value = '';
		}
	});
	const log = E('pre', { class: 'dx-log', tabindex: '0' }, [ui.logs ? ui.logs.join('\n') || 'Журнал пуст' : 'Загружаем журнал…']);
	// Latest lines are at the end of the log.
	window.requestAnimationFrame(() => { log.scrollTop = log.scrollHeight; });
	return [
		section('Сервис', [
			E('div', { class: 'dx-row dx-inline-actions dx-fill' }, [
				make('Перезапустить VPN', 'restart', 'VPN перезапущен', 'Перезапускаем…', {
					title: 'Перезапустить VPN?', text: 'Соединения прервутся на несколько секунд.', confirm: 'Перезапустить'
				}),
				make('Обновить базы сайтов', 'geo', 'Обновление баз завершилось', 'Обновляем…'),
				make('Проверить обновления', 'panel_check', '', 'Проверяем…'),
				make('Обновить пресеты', 'presets_sync', 'Пресеты проверены', 'Проверяем…')
			]),
			...ui.errors('restart', 'geo', 'panel_check', 'presets_sync'),
			...panelUpdate(data.management, ui, disabled)
		]),
		...(data.xray ? [section('Настройки Xray', [
			switchRow('Заменять целевой адрес соединения', data.xray.override_destination,
				ui.setXrayDestination, disabled, 'dx-xray-destination', ui.pending('xray_settings')),
			...ui.errors('xray_settings'),
			E('p', { class: 'dx-note' },
				'Xray подставляет домен из трафика вместо IP, когда может определить имя. Настройка действует на все маршруты Xray.')
		])] : []),
		section('Журнал', [
			switchRow('Только ошибки', ui.onlyErrors, state => ui.showLogs(state), ui.busy, 'dx-log-errors'),
			...ui.errors('logs'),
			log,
			E('div', { class: 'dx-row dx-inline-actions' }, [
				actionButton('Скопировать', () => ui.copyLog(), ui.busy || !ui.logs?.length, 'dx-retry dx-log-copy')
			])
		]),
		section('Резервная копия', [
			E('div', { class: 'dx-row dx-inline-actions dx-fill' }, [
				ui.action('backup', 'Скачать настройки', ui.downloadBackup, disabled, 'Готовим файл…'),
				ui.action('restore', 'Восстановить из файла…', () => file.click(), disabled, 'Восстанавливаем…', 'dx-retry dx-danger'),
				make('Сбросить настройки', 'reset', 'Исходные настройки восстановлены', 'Сбрасываем…', {
					title: 'Сбросить настройки VPN?',
					text: 'Настройки вернутся к состоянию до настройки DoxfieVPN. Текущая конфигурация сохранится на роутере перед сбросом.',
					confirm: 'Сбросить', danger: true
				}),
				file
			]),
			...ui.errors('backup', 'restore', 'reset')
		]),
		section('Информация', [
			...Object.entries({ doxfie: 'DoxfieVPN', passwall: 'PassWall2', xray: 'Xray' }).map(([key, label]) =>
				row(label, data.management.versions[key] ?? '—')),
			linkRow('Инструкция', 'https://github.com/doxfie/doxfie-openwrt'),
			linkRow('Расширенные настройки PassWall2', passwall + '/settings')
		])
	];
}

function dnsTab(data, ui) {
	const dns = data.management.dns;
	return [
		section('Резолверы', [
			row('DoH', dns.doh.length ? dns.doh.map(value => {
				try { return new URL(value).hostname; } catch { return value; }
			}).join(', ') : 'Не настроен'),
			row('DNS для прямого трафика', dns.direct || 'По умолчанию'),
			row('DNS для VPN', dns.remote || 'По умолчанию'),
			row('FakeDNS для правил', dns.fake ? 'Включен' : 'Выключен'),
			linkRow('Настройки DNS в PassWall2', passwall + '/settings')
		]),
		section('Проверка DNS с роутера', [
			row('Локальный DNS', ui.dns ? ui.dns.lan ? 'Отвечает' : 'Нет ответа' : '—'),
			row('Резолвер прямого трафика', ui.dns ? ui.dns.direct ? 'Отвечает' : 'Нет ответа' : '—'),
			...ui.errors('dns_check')
		], ui.action('dns_check', 'Проверить DNS', () => ui.run('dns_check', {}, ''), ui.busy || !L.hasViewPermission(), 'Проверяем…'))
	];
}

function devicesTab(data, ui) {
	const rows = data.management.devices.flatMap(device => {
		const key = 'device:' + device.mac;
		const onChange = async mode => {
			if (mode !== device.mode && (!data.enabled || await confirmDialog({
				title: 'Изменить маршрут устройства?', text: 'VPN перезапустится, соединения прервутся на несколько секунд.',
				confirm: 'Изменить'
			}))) {
				ui.run('device', {
					mac: device.mac, expected: device.mode, mode,
					profile: data.shunt?.id, revision: data.shunt?.shared?.revision
				}, 'Маршрут устройства сохранен', { key });
			} else {
				ui.draw();
			}
		};
		const label = device.name + (device.ip ? ' · ' + device.ip : '') + ' · ' + device.mac;
		return [
			E('div', { class: 'dx-row', 'aria-busy': String(ui.pending(key)) }, control(
				label + (ui.pending(key) ? ' · Сохраняем…' : ''), [
					['normal', 'Как настроено'], ['direct', 'Все напрямую'], ['vpn', 'Все через VPN']
				], device.mode, onChange, ui.busy || !data.shunt?.shared || !L.hasViewPermission(), 'dx-dev-' + device.mac.replace(/:/g, ''))),
			...ui.errors(key)
		];
	});
	if (!rows.length)
		rows.push(row('Нет активных DHCP-аренд', ''));
	if (data.management.strict)
		rows.push(E('p', { class: 'dx-note' }, 'Защита выбранных сервисов действует и для устройств с прямым маршрутом.'));
	return [section('Устройства', rows)];
}

const countries = {
	'Финляндия': 'FI', 'Германия': 'DE', 'Польша': 'PL',
	'Нидерланды': 'NL', 'Австрия': 'AT', 'США': 'US'
};

const passwall = L.url('admin', 'services', 'passwall2');
const assets = L.resource('doxfie');
const sharedRoute = '@shared';

function section(title, rows, action) {
	return E('section', { class: 'dx-section' }, [
		E('div', { class: 'dx-section-head' }, [E('h2', {}, title), ...(action ? [action] : [])]),
		E('div', { class: 'dx-card' }, rows)
	]);
}

function dot(color) {
	return E('span', { class: `dx-dot dx-${color}`, 'aria-hidden': 'true' });
}

function row(label, value, leading) {
	return E('div', { class: 'dx-row' }, [
		...(leading ? [leading] : []), E('span', { class: 'dx-label' }, [label]),
		E('span', { class: 'dx-value' }, [value])
	]);
}

function linkRow(label, href) {
	return E('a', { class: 'dx-row dx-link-row', href }, [
		E('span', { class: 'dx-label' }, label),
		E('span', { class: 'dx-chevron', 'aria-hidden': 'true' })
	]);
}

function bridgeName(node) {
	return node.name.replace(/^[\u{1f1e6}-\u{1f1ff}]{2}\s*/u, '')
		.replace(/\s*\[RU-bridge\]/g, ' · мост').trim() || node.name;
}

function bridgeFlag(node) {
	const country = Object.keys(countries).find(name => bridgeName(node).includes(name));
	return country ? E('img', { class: 'dx-flag', src: `${assets}/flags/${countries[country]}.svg`, alt: '' }) : null;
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

function vpnSwitch(enabled, onChange, disabled) {
	const button = E('button', {
		type: 'button', role: 'switch', class: 'dx-switch', 'aria-label': 'VPN',
		'aria-checked': enabled ? 'true' : 'false'
	}, [E('span', { class: 'dx-switch-knob', 'aria-hidden': 'true' })]);
	button.disabled = !!disabled;
	button.addEventListener('click', () => {
		// Move the knob right away; the page redraws from the router's answer.
		button.setAttribute('aria-checked', enabled ? 'false' : 'true');
		onChange(!enabled);
	});
	return button;
}

function home(data, ui) {
	const [status, color] = ui.pending('vpn') ? ['Переключаем VPN…', 'neutral'] : !data.enabled ? ['VPN выключен', 'neutral'] :
		data.running ? ['VPN работает', 'good'] : ['VPN не запущен', 'bad'];
	return [
		E('section', { class: 'dx-card dx-hero' }, [
			E('div', { class: 'dx-hero-status' }, [
				dot(color), E('h1', {}, status),
				...(data.management ? [vpnSwitch(data.enabled, enabled => ui.toggleVpn(enabled),
					ui.busy || !L.hasViewPermission())] : [])
			]),
			...ui.errors('vpn'),
			E('a', { class: 'dx-row dx-link-row', href: '#servers' }, [
				E('span', { class: 'dx-label' }, 'Сервер'),
				E('span', { class: 'dx-value' }, [modeLabel(data)]),
				E('span', { class: 'dx-chevron', 'aria-hidden': 'true' })
			])
		]),
		...(data.management ? [section('Проверка сервисов с роутера', [...checkedServices(ui.services), ...ui.errors('checks')],
			ui.action('checks', 'Проверить', () => ui.run('checks', {}, ''),
				ui.busy || !L.hasViewPermission(), 'Проверяем…'))] : []),
		section('Состояние', [
			row('Подписка', data.has_subscription ? 'Настроена' : 'Не настроена',
				dot(data.has_subscription ? 'good' : 'neutral')),
			...(data.management && !data.management.zapret_installed ? [
				row('Zapret', 'Помогает открывать заблокированные сайты без VPN.'),
				E('div', { class: 'dx-row' }, [
					ui.action('zapret_install', 'Установить zapret', () => ui.run('zapret_install', {}, 'Zapret установлен'),
						ui.busy || !L.hasViewPermission(), 'Устанавливаем…')
				])
			] : [row('Zapret', data.zapret ? 'Запущен' : 'Остановлен', dot(data.zapret ? 'good' : 'neutral'))]),
			...ui.errors('zapret_install'),
			...(data.management?.zapret_page ? [linkRow('Открыть Zapret Manager', L.url('admin', 'services', data.management.zapret_page))] : []),
			...(data.management && data.zapret ? [
				row('Исключения DoxfieVPN в Zapret', data.management.zapret_excluded ? 'Добавлены' : 'Проверь настройки')
			] : []),
			...(data.management?.presets.some(preset => preset.strict && preset.enabled) ? [
				row('Защита от прямого доступа', data.management.strict ? 'Настроена' : 'Требует проверки',
					dot(data.management.strict ? 'good' : 'bad'))
			] : []),
			linkRow('Расширенные настройки PassWall2', `${passwall}/settings`)
		])
	];
}

function latencyLabel(result, checking) {
	if (checking && !result)
		return '…';
	if (result?.state === 'ok' && Number.isFinite(result.ms))
		return Math.round(result.ms).toLocaleString('ru-RU') + ' мс';
	if (result?.state === 'timeout')
		return 'Нет ответа';
	if (result?.state === 'http_error')
		return `HTTP ${result.code}`;
	return result ? 'Нет замера' : '—';
}

function sharedServer(shared, nodes, busy, onChange) {
	const fallbacks = nodes.filter(node => shared.auto_fallbacks.includes(node.id));
	const inputs = shared.mode === 'auto' ? fallbacks : nodes;
	const selection = inputs.some(node => node.id === shared.target);
	const options = inputs.map(node => E('option', { value: node.id }, [bridgeName(node)]));
	if (!selection)
		options.unshift(E('option', { value: '', disabled: '' }, ['Выбрать страну']));
	const select = E('select', { class: 'dx-route-select', id: 'dx-shared-target' }, options);
	select.value = selection ? shared.target : '';
	select.disabled = busy || !inputs.length;
	select.addEventListener('change', () => onChange(shared.mode, select.value));

	const switchMode = E('button', { type: 'button', class: 'dx-retry' },
		shared.mode === 'auto' ? 'Выбрать вручную' : 'Включить Авто');
	switchMode.disabled = busy || (shared.mode === 'manual' && !fallbacks.length);
	switchMode.addEventListener('click', () => {
		if (shared.mode === 'auto')
			onChange('manual', '');
		else
			onChange('auto', fallbacks.find(node => node.id === shared.target)?.id ?? fallbacks[0].id);
	});

	const rows = [
		row('Режим', shared.mode === 'auto' ? 'Авто' : 'Вручную'),
		E('div', { class: 'dx-row' }, [
			E('label', { class: 'dx-label', for: select.id }, shared.mode === 'auto' ? 'Запасной сервер' : 'Страна'),
			select
		]),
		E('p', { class: 'dx-note' }, fallbacks.length ?
			'Используется правилами с маршрутом «Общий сервер».' :
			'Для Авто нужны два подходящих сервера в одной группе подписки.')
	];
	if (shared.mode === 'auto' || fallbacks.length)
		rows.push(E('div', { class: 'dx-row' }, [switchMode]));
	return section('Общий сервер', rows);
}

function parseProxyUrl(value) {
	const parts = /^(https?|socks5):\/\/(?:[^/?#\\]*@)?(\[[0-9a-f:.]+\]|[a-z0-9.-]+):(\d{1,5})\/?$/i.exec(value.trim());
	if (!parts)
		return null;
	const [, kind, host, port] = parts;
	try {
		const url = new URL(value.trim());
		const username = decodeURIComponent(url.username);
		const password = decodeURIComponent(url.password);
		if (+port < 1 || +port > 65535 || !!username !== !!password)
			return null;
		return { kind: kind.toLowerCase(), host, port, username, password };
	} catch {
		return null;
	}
}

function proxyEditor(proxy, busy, ui) {
	const save = ui.action('proxy_save:' + (proxy?.id ?? ''), 'Сохранить', null, busy, 'Сохраняем…', 'dx-apply');
	save.type = 'submit';
	const fields = [
		['name', 'Название', 'text', proxy?.name, { required: '', maxlength: 80 }],
		['host', 'Адрес', 'text', proxy?.host, { required: '', maxlength: 253, spellcheck: 'false' }],
		['port', 'Порт', 'number', proxy?.port, { required: '', min: 1, max: 65535, step: 1 }],
		['sni', 'Имя в сертификате (SNI)', 'text',
			proxy?.sni === proxy?.host?.toLowerCase() ? '' : proxy?.sni,
			{ maxlength: 253, spellcheck: 'false', placeholder: 'По умолчанию: адрес прокси' }],
		['username', 'Логин', 'text', '', { maxlength: 1024, autocomplete: 'off', spellcheck: 'false' }],
		['password', 'Пароль', 'password', '', { maxlength: 1024, autocomplete: 'new-password' }]
	];
	const inputs = {};
	const rows = fields.map(([key, label, type, value, options]) => {
		const id = 'dx-proxy-' + key;
		const input = inputs[key] = E('input', { class: 'dx-input', id, type, ...options });
		input.value = value ?? '';
		input.disabled = busy;
		return E('div', { class: 'dx-row dx-proxy-field' }, [
			E('label', { class: 'dx-label', for: id }, [label]), input
		]);
	});
	const authOptions = [
		...(proxy?.authenticated ? [['keep', 'Оставить сохраненную']] : []),
		['set', proxy?.authenticated ? 'Заменить логин и пароль' : 'Указать логин и пароль'],
		['none', 'Без авторизации']
	];
	let auth = proxy?.authenticated ? 'keep' : 'none';
	let kind = proxy?.kind ?? 'http';
	const syncAuth = () => {
		for (const input of [inputs.username, inputs.password]) {
			input.closest('.dx-row').hidden = auth !== 'set';
			input.disabled = busy || auth !== 'set';
			input.required = auth === 'set';
			if (auth !== 'set')
				input.value = '';
		}
	};
	const syncKind = () => {
		inputs.sni.closest('.dx-row').hidden = kind !== 'https';
		inputs.sni.disabled = busy || kind !== 'https';
	};
	const typeControl = control('Тип', proxyTypes, kind, next => { kind = next; syncKind(); }, busy, 'dx-proxy-type');
	const authControl = control('Авторизация', authOptions, auth, next => { auth = next; syncAuth(); }, busy, 'dx-proxy-auth');
	const urlInput = E('input', {
		class: 'dx-input', id: 'dx-proxy-url', type: 'password', autocomplete: 'new-password',
		placeholder: 'socks5://логин:пароль@адрес:порт', maxlength: 4096,
		...(busy ? { disabled: '' } : {})
	});
	const importError = E('div', { class: 'dx-row dx-help', role: 'status', hidden: '' },
		'Укажи http://, https:// или socks5://, адрес и порт. Для авторизации нужны логин и пароль.');
	const fillFromUrl = () => {
		const parts = parseProxyUrl(urlInput.value);
		importError.hidden = !!parts;
		if (!parts)
			return;
		typeControl[1].value = kind = parts.kind;
		authControl[1].value = auth = parts.username ? 'set' : 'none';
		inputs.host.value = parts.host;
		inputs.port.value = parts.port;
		inputs.sni.value = '';
		inputs.username.value = parts.username;
		inputs.password.value = parts.password;
		urlInput.value = '';
		syncAuth();
		syncKind();
		inputs.name.focus();
	};
	urlInput.addEventListener('keydown', event => {
		if (event.key === 'Enter') {
			event.preventDefault();
			fillFromUrl();
		}
	});
	const form = E('form', { class: 'dx-proxy-form', autocomplete: 'off' }, [
		E('div', { class: 'dx-row dx-proxy-field dx-proxy-row' }, [
			E('label', { class: 'dx-label', for: 'dx-proxy-url' }, 'Ссылка на прокси'),
			E('div', { class: 'dx-inline-actions dx-proxy-import' }, [
				urlInput, actionButton('Разобрать', fillFromUrl, busy)
			])
		]),
		importError,
		rows[0],
		E('div', { class: 'dx-row dx-proxy-field' }, typeControl),
		...rows.slice(1, 4),
		E('div', { class: 'dx-row dx-proxy-field' }, authControl),
		...rows.slice(4),
		E('div', { class: 'dx-row dx-inline-actions' }, [
			save,
			actionButton('Отмена', () => { ui.proxyEdit = null; ui.draw(); }, busy)
		])
	]);
	syncAuth();
	syncKind();
	form.addEventListener('submit', event => {
		event.preventDefault();
		ui.saveProxy({
			id: proxy?.id ?? '', revision: proxy?.revision ?? '', auth, kind,
			name: inputs.name.value.trim(), host: inputs.host.value.trim(), port: inputs.port.valueAsNumber,
			...(kind === 'https' ? { sni: inputs.sni.value.trim() } : {}),
			...(auth === 'set' ? { username: inputs.username.value, password: inputs.password.value } : {})
		});
	});
	return form;
}

function personalProxies(data, busy, ui) {
	const disabled = busy || !L.hasViewPermission();
	const proxies = data.proxies ?? [];
	const rows = proxies.flatMap(proxy => {
		const endpoint = proxy.host.includes(':') && !proxy.host.startsWith('[') ? '[' + proxy.host + ']' : proxy.host;
		const result = ui.proxyResults.get(proxy.id);
		const checked = result?.revision === proxy.revision;
		const references = proxy.references ?? [];
		const details = checked ? [
			proxy.kind === 'socks5' ? 'SOCKS5 ' + (result.socks_reply ?? (result.exit === 97 ? '· ошибка рукопожатия' : '—')) :
				'CONNECT ' + (result.connect || '—'),
			'HTTP ' + (result.code || '—'), ...(result.ip ? ['IP ' + result.ip] : []),
			...(result.loc ? ['loc ' + result.loc] : []), ...(result.colo ? ['colo ' + result.colo] : []),
			result.ms + ' мс',
			...(result.proxy_verify_error ? ['Сертификат прокси: ошибка проверки'] : []),
			...(result.exit ? ['curl ' + result.exit] : [])
		].join(' · ') : '';
		return [
			E('div', { class: 'dx-row dx-proxy-row' }, [
				E('div', { class: 'dx-proxy-address' }, [
					E('div', { class: 'dx-label' }, [proxy.name]),
					E('div', { class: 'dx-help' }, [proxyTypeName[proxy.kind] + ' · ' + endpoint + ':' + proxy.port]),
					...(proxy.sni && proxy.sni !== proxy.host ? [E('div', { class: 'dx-help' }, 'SNI · ' + proxy.sni)] : [])
				]),
				E('div', { class: 'dx-inline-actions' }, [
					ui.action('proxy_test:' + proxy.id, 'Проверить', () => ui.testProxy(proxy), disabled || !!ui.proxyEdit, 'Проверяем…'),
					actionButton('Изменить', () => { ui.proxyEdit = proxy; ui.draw(); }, disabled || !!ui.proxyEdit),
					ui.action('proxy_delete:' + proxy.id, 'Удалить', () => ui.deleteProxy(proxy),
						disabled || !!ui.proxyEdit || !!references.length, 'Удаляем…', 'dx-retry dx-danger')
				])
			]),
			...(references.length ? [E('ul', { class: 'dx-proxy-references dx-help' },
				references.map(ref => E('li', {}, [ref.label + (ref.active ? '' : ' (неактивно)')])))] : []),
			...(checked ? [row(result.ok ? 'Прокси работает' : 'Проверка не прошла', details, dot(result.ok ? 'good' : 'bad'))] : []),
			...(ui.proxyEdit?.id === proxy.id ? [proxyEditor(ui.proxyEdit, disabled, ui)] : []),
			...ui.errors('proxy_test:' + proxy.id, 'proxy_delete:' + proxy.id, 'proxy_save:' + proxy.id)
		];
	});
	if (ui.proxyEdit?.id === '')
		rows.push(proxyEditor(null, disabled, ui));
	else if (!proxies.length)
		rows.push(row('Личных прокси пока нет', ''));
	rows.push(...ui.errors('proxy_save:'));
	return section('Личные прокси', rows, actionButton('Добавить', () => {
		ui.proxyEdit = { id: '' };
		ui.draw();
	}, disabled || !!ui.proxyEdit));
}

function servers(data, pingButton, results, checking, shared, busy, onSharedChange, ui) {
	const nodes = data.nodes;
	const fallback = nodes.find(node => node.id === data.fallback);
	const routes = [row('Маршрутизация', modeLabel(data))];
	if (data.mode === 'rules') {
		routes.push(E('p', { class: 'dx-note' },
			'Правила PassWall2 определяют, какие сайты открываются напрямую и через какой сервер идут остальные.'));
	}
	if (data.mode === 'auto')
		routes.push(row('Запасной сервер', fallback ? bridgeName(fallback) : '—'));
	routes.push(linkRow(data.mode === 'rules' ? 'Настроить правила в PassWall2' : 'Настроить сервер в PassWall2',
		`${passwall}/settings`));

	const nodeRows = nodes.map(node => {
		const selected = data.mode === 'manual' && node.id === data.selected;
		const name = bridgeName(node) + (selected ? ' · выбран' : '');
		const latency = E('span', { class: 'dx-server-latency', 'data-server-id': node.id },
			latencyLabel(results.get(node.id), checking));
		return row(name, latency, bridgeFlag(node));
	});
	if (!nodeRows.length)
		nodeRows.push(row('В PassWall2 пока нет серверов', ''));
	nodeRows.push(E('div', { class: 'dx-server-ping-error' }, ui.errors('server_ping')));

	return [
		data.management ? openSubscription(data, ui) : section('Подписка', [
			row('Ссылка', data.has_subscription ? '••••••••••••' : 'Не настроена'),
			linkRow(data.has_subscription ? 'Изменить подписку в PassWall2' : 'Добавить подписку в PassWall2',
				`${passwall}/node_subscribe`)
		]),
		shared && L.hasViewPermission() ? sharedServer(shared, nodes, busy, onSharedChange) : section('Сервер', routes),
		personalProxies(data, busy, ui),
		section('Серверы из подписки', nodeRows, nodes.length ? pingButton : null)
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

function siteRule(rule, data, shared, drafts, busy, onChange) {
	const choices = siteChoices(data, !!shared);
	if (!L.hasViewPermission() || !rule.editable || !choices.length)
		return row(rule.name, rule.linked ? 'Общий сервер' : routeLabel(rule.route));

	const current = rule.linked ? sharedRoute : rule.target;
	const options = choices.map(([value, label]) => E('option', { value }, [label]));
	if (!rule.linked && !choices.some(([value]) => value === rule.target))
		options.unshift(E('option', { value: rule.target }, [routeLabel(rule.route)]));
	const select = E('select', { class: 'dx-route-select', id: 'dx-route-' + rule.id }, options);
	select.value = drafts.get(rule.id) ?? current;
	select.disabled = busy;
	select.addEventListener('change', () => onChange(rule, select.value));
	return E('div', { class: 'dx-row dx-route-row' }, [
		E('label', { class: 'dx-label', for: select.id }, [rule.name]), select
	]);
}

function sites(data, shared, drafts, busy, onChange, ui) {
	const shunt = data.shunt;
	const summary = shunt ? row('Остальные сайты', routeLabel(shunt.fallback)) :
		row('Маршрут для сайтов', modeLabel(data));
	const sections = [section('Маршрутизация', [
		summary, linkRow('Настроить правила в PassWall2', passwall + '/settings')
	])];
	if (shunt && data.management && shared) {
		sections.push(section('Пресеты', presetRows(data, ui, false)));
		sections.push(section('Свои сайты', customRows(data, ui, false)));
		if (data.management.presets.some(preset => preset.strict && preset.enabled)) {
			const labels = { routes: 'Маршруты', fake: 'FakeDNS', firewall: 'Правила firewall4', dns: 'Списки DNS' };
			const checks = Object.entries(labels).map(([key, label]) =>
				row(label, ui.protection ? ui.protection[key] ? 'На месте' : 'Проверь настройки' : '—'));
			sections.push(section('Защита от прямого доступа', [...checks, ...ui.errors('leak_check')],
				ui.action('leak_check', 'Проверить защиту', () => ui.run('leak_check', {}, ''),
					ui.busy || !L.hasViewPermission(), 'Проверяем…')));
		}
	}
	const managedIds = new Set(data.management?.presets.filter(preset => preset.owned).map(preset => 'dx_' + preset.id) ?? []);
	if (data.management?.custom.owned)
		managedIds.add('dx_custom');
	const other = shunt?.rules.filter(rule => !managedIds.has(rule.id));
	if (other)
		sections.push(section(data.management ? 'Другие правила PassWall2' : 'Правила PassWall2', other.length ? other.map(rule =>
			siteRule(rule, data, shared, drafts, busy, onChange)
		) : [row('В этой группе пока нет правил', '')]));
	return sections;
}

function fetchOverview() {
	return overview().then(data => typeof data?.configured === 'boolean' ? data : null, () => null);
}

function setupScreen(data, ui) {
	const step = ui.wizardDone ? 3 : data.management.subscription.managed ? 2 : 1;
	const heading = E('h1', { class: 'dx-wizard-title' }, ['Настройка DoxfieVPN']);
	const progress = E('ol', { class: 'dx-steps', 'aria-label': 'Этапы настройки' },
		['Подписка', 'Что через VPN', 'Проверка'].map((label, index) =>
			E('li', { 'aria-current': step === index + 1 ? 'step' : 'false' }, [label])));
	if (!L.hasViewPermission())
		return [heading, progress, section('Первая настройка', [row('Требуется доступ на изменение', '')])];
	if (step === 1)
		return [heading, progress, section('Подписка', subscriptionEditor(ui, true))];
	if (step === 2) {
		const finish = ui.action('rules', 'Применить и проверить', () => ui.applyConfiguration(true),
			ui.busy, 'Применяем…', 'dx-apply');
		return [heading, progress, section('Что пускать через VPN', presetRows(data, ui, true)),
			section('Свои сайты', customRows(data, ui, true)), E('div', { class: 'dx-inline-actions' }, [finish]),
			...ui.errors('rules')];
	}
	return [heading, progress, section('Проверка сервисов с роутера', [
		...checkedServices(ui.services), ...ui.errors('wizard_checks')
	], ui.pending('wizard_checks') ? E('span', { role: 'status' }, 'Проверяем…') : null),
		E('div', { class: 'dx-inline-actions' }, [actionButton('Готово', () => {
			ui.wizardDone = false;
			ui.draw();
		}, ui.busy, 'dx-apply')])];
}

const tabs = [
	{ id: 'home', label: 'Главная', icon: 'home' },
	{ id: 'servers', label: 'Серверы', icon: 'servers' },
	{ id: 'sites', label: 'Сайты', icon: 'sites' },
	{ id: 'dns', label: 'DNS', icon: 'dns' },
	{ id: 'devices', label: 'Устройства', icon: 'devices' },
	{ id: 'service', label: 'Обслуживание', icon: 'service' }
];

return view.extend({
	load: fetchOverview,

	render(initial) {
		let data = initial;
		let checking = false;
		const results = new Map();
		let activeTab;
		const drafts = new Map();
		let sharedDraft;
		let applying = false;
		let applyMessage = '';
		let pendingAction;
		let toastTimer;
		const errors = new Map();
		const panel = E('div', { class: 'dx-panel' });
		const links = tabs.map(tab => E('a', { 'aria-label': tab.label, href: `#${tab.id}`, class: `dx-tab dx-tab-${tab.icon}` }, tab.label));
		const heading = E('h1', { class: 'dx-page-title' }, 'DoxfieVPN');
		const navigation = E('nav', { class: 'dx-nav', 'aria-label': 'DoxfieVPN' }, links);
		const toast = E('div', { class: 'dx-toast', role: 'status', 'aria-atomic': 'true' });
		const ui = { busy: false, subscriptionUrl: '', subscriptionEditing: false, proxyResults: new Map(), draw: () => draw() };
		const retry = E('button', { type: 'button', class: 'dx-retry' }, 'Повторить');
		const pingButton = E('button', { type: 'button', class: 'dx-ping', 'data-dx-action': 'server_ping' }, 'Проверить');
		const applyButton = E('button', { type: 'button', class: 'dx-apply' }, 'Применить');
		const discardButton = E('button', { type: 'button', class: 'dx-retry' }, 'Отменить');
		const applyNote = E('div', { class: 'dx-route-note', role: 'status' });
		const dismissApply = actionButton('Закрыть', () => {
			applyMessage = '';
			ui.setError('rules');
			drawBar();
		});
		const bar = E('div', { class: 'dx-card dx-route-actions', hidden: '' }, [
			applyNote, E('div', { class: 'dx-route-buttons' }, [dismissApply, discardButton, applyButton])
		]);
		ui.pending = key => pendingAction === key;
		ui.action = (key, title, callback, disabled, busyTitle, kind) => {
			const pending = ui.pending(key);
			const button = actionButton([
				E('span', {}, pending ? busyTitle : title),
				E('span', { class: 'dx-action-width', 'aria-hidden': 'true' }, pending ? title : busyTitle)
			], event => {
				if (ui.pending(key))
					event.preventDefault();
				else
					callback?.(event);
			}, disabled && !pending, kind);
			button.dataset.dxAction = key;
			if (pending)
				button.setAttribute('aria-disabled', 'true');
			return button;
		};
		const focusAction = key => [...panel.querySelectorAll('[data-dx-action]')]
			.find(button => button.dataset.dxAction === key)?.focus({ preventScroll: true });
		ui.setError = (key, message) => {
			if (message)
				errors.set(key, message);
			else
				errors.delete(key);
		};
		ui.errors = (...keys) => keys.filter(key => errors.has(key)).map(key =>
			E('div', { class: 'dx-action-error' }, [
				E('span', { role: 'alert' }, errors.get(key)),
				actionButton('Закрыть', () => {
					ui.setError(key);
					draw();
					focusAction(key);
				})
			]));
		const currentShared = () => {
			const shared = data?.shunt?.shared;
			return shared ? { ...shared, ...sharedDraft } : null;
		};
		const hasDrafts = () => !!(drafts.size || sharedDraft || ui.configDraft);
		const validSharedSelection = () => {
			if (!sharedDraft && !Array.from(drafts.values()).includes(sharedRoute))
				return true;
			const shared = currentShared();
			return shared?.mode === 'auto' ? shared.auto_fallbacks.includes(shared.target) :
				data?.nodes.some(node => node.id === shared?.target);
		};
		const drawBar = () => {
			const valid = validSharedSelection();
			const error = applyMessage || errors.get('rules');
			const saving = applying || ui.pending('rules');
			bar.hidden = (!!data?.management?.setup || ui.wizardDone) || (!hasDrafts() && !saving && !error);
			applyNote.textContent = error ||
				(valid ? 'Есть несохраненные изменения' : 'Выбери страну на вкладке «Серверы»');
			applyButton.textContent = saving ? 'Применяем…' : 'Применить';
			applyButton.hidden = !hasDrafts() && !saving;
			discardButton.hidden = !hasDrafts();
			dismissApply.hidden = !error;
			applyButton.disabled = saving || ui.busy || !valid;
			discardButton.disabled = saving || ui.busy;
		};
		const onRouteChange = (rule, target) => {
			if (target === (rule.linked ? sharedRoute : rule.target))
				drafts.delete(rule.id);
			else
				drafts.set(rule.id, target);
			drawBar();
		};
		const onSharedChange = (mode, target) => {
			const shared = data.shunt.shared;
			sharedDraft = mode === shared.mode && target === shared.target ? null : { mode, target };
			draw();
			panel.querySelector('.dx-route-select')?.focus();
		};
		const syncSubscriptionLink = async show => {
			if (!show) {
				ui.subscriptionLink = null;
				ui.setError('subscription_link');
				return;
			}
			if (ui.subscriptionLink)
				return;
			const link = ui.subscriptionLink = { loading: true };
			try {
				const { url } = await manage('subscription_link', {});
				if (ui.subscriptionLink === link && typeof url === 'string' && url)
					link.row = subscriptionLinkRow(url, ui);
			} catch {
				if (ui.subscriptionLink === link)
					ui.setError('subscription_link', 'Не удалось прочитать ссылку подписки.');
			} finally {
				if (ui.subscriptionLink === link) {
					link.loading = false;
					draw();
				}
			}
		};
		const draw = () => {
			const focusedAction = panel.contains(document.activeElement) ? document.activeElement?.dataset.dxAction : null;
			const visibleTabs = data?.management ? tabs : tabs.slice(0, 3);
			const id = visibleTabs.find(tab => tab.id === window.location.hash.slice(1))?.id ?? 'home';
			navigation.hidden = !!data?.management?.setup || !!ui.wizardDone;
			heading.hidden = navigation.hidden;
			links.forEach((link, i) => { link.hidden = i >= visibleTabs.length; });
			const animate = activeTab != null && activeTab !== id;
			activeTab = id;
			syncSubscriptionLink(id === 'servers' && data?.configured && !navigation.hidden &&
				data.has_subscription && data.management?.subscription.refreshable && L.hasViewPermission());
			links.forEach((link, i) => {
				if (tabs[i].id === id)
					link.setAttribute('aria-current', 'page');
				else
					link.removeAttribute('aria-current');
			});
			let content;
			if (!data?.configured) {
				const message = data ? 'В PassWall2 нет настроек' : 'Не удалось прочитать настройки роутера';
				const rows = [row(message, '')];
				if (!data)
					rows.push(E('div', { class: 'dx-row' }, retry));
				content = [section('Состояние', rows)];
			} else if (data.management?.setup || ui.wizardDone) {
				content = setupScreen(data, ui);
			} else if (id === 'servers') {
				content = servers(data, pingButton, results, checking, currentShared(), applying || ui.busy, onSharedChange, ui);
			} else if (id === 'sites') {
				content = sites(data, currentShared(), drafts, applying || ui.busy, onRouteChange, ui);
			} else if (id === 'dns') {
				content = dnsTab(data, ui);
			} else if (id === 'devices') {
				content = devicesTab(data, ui);
			} else if (id === 'service') {
				content = serviceTab(data, ui);
			} else {
				content = home(data, ui);
			}
			if (data?.configured && !navigation.hidden && id !== 'service' && data.management?.update)
				content.unshift(E('div', { class: 'dx-card dx-update-banner', role: 'region', 'aria-label': 'Обновление DoxfieVPN' },
					panelUpdate(data.management, ui, applying || ui.busy || !L.hasViewPermission())));
			dom.content(panel, [E('div', { class: animate ? 'dx-tab-content dx-tab-enter' : 'dx-tab-content' }, content)]);
			if (focusedAction)
				focusAction(focusedAction);
			drawBar();
			syncLogTimer();
		};
		discardButton.addEventListener('click', () => {
			drafts.clear();
			sharedDraft = null;
			ui.configDraft = null;
			applyMessage = '';
			ui.setError('rules');
			draw();
		});
		applyButton.addEventListener('click', async () => {
			if (applying || ui.busy || !hasDrafts() || !validSharedSelection())
				return;
			if (ui.configDraft && !drafts.size && !sharedDraft) {
				await ui.applyConfiguration(false);
				return;
			}
			if (ui.configDraft && !ui.validConfiguration(ui.configDraft))
				return;
			if (!await confirmDialog({
				title: 'Сохранить выбранные маршруты?',
				text: data.enabled ? 'Если активный маршрут изменится, VPN перезапустится.' : '',
				confirm: 'Сохранить'
			}))
				return;

			const { id, rules, shared } = data.shunt;
			const changes = rules.filter(rule => drafts.has(rule.id)).map(rule => ({
				rule: rule.id, expected: rule.target, target: drafts.get(rule.id)
			}));
			applying = true;
			applyMessage = '';
			ui.setError('rules');
			draw();

			let state;
			try {
				({ state } = await applyRoutes(id, changes, sharedDraft ?? {}, shared?.revision ?? '', ui.configDraft ?? {}));
				if (state === 'running' && ui.configDraft) {
					for (let attempt = 0; attempt < 45 && state === 'running'; attempt++) {
						await new Promise(resolve => window.setTimeout(resolve, 1000));
						({ state } = await operation());
					}
					if (state === 'done') {
						ui.configDraft = null;
						state = 'saved_no_restart';
					}
				} else if (state === 'running') {
					for (let attempt = 0; attempt < 30 && state === 'running'; attempt++) {
						await new Promise(resolve => window.setTimeout(resolve, 1000));
						({ state } = await applyState());
					}
				}
			} catch {
				state = 'unknown';
			}
			const updated = await fetchOverview();
			if (updated) {
				data = updated;
				if (state === 'failed' || state === 'busy') {
					for (const change of changes) {
						const rule = updated.shunt?.rules.find(rule => rule.id === change.rule);
						if (updated.shunt?.id !== id || !rule?.editable || rule.target !== change.expected ||
							(change.target === sharedRoute && updated.shunt.shared?.revision !== shared?.revision))
							drafts.delete(change.rule);
					}
					if (updated.shunt?.id !== id || updated.shunt.shared?.revision !== shared?.revision)
						sharedDraft = null;
				} else {
					drafts.clear();
					sharedDraft = null;
				}
			}
			if (state === 'applied' && updated?.enabled && !updated.running)
				state = 'restart_failed';
			const messages = {
				applied: 'Маршруты применены',
				saved: 'Маршруты сохранены. VPN выключен',
				saved_no_restart: 'Маршруты сохранены',
				running: 'Маршруты сохранены. PassWall2 еще перезапускается',
				restart_failed: 'Маршруты сохранены. Проверь перезапуск в PassWall2',
				conflict: 'Настройки изменились. Проверь маршруты перед повторным выбором',
				shared_conflict: 'Балансировщик используется другими настройками PassWall2',
				busy: 'PassWall2 уже выполняет перезапуск',
				failed: 'Сохранить маршруты не удалось',
				invalid: 'Некорректный выбор маршрута'
			};
			const message = messages[state] ?? operationMessages[state] ?? 'Не удалось подтвердить применение маршрутов';
			if (['applied', 'saved', 'saved_no_restart'].includes(state))
				ui.notify(message);
			else
				applyMessage = message;
			applying = false;
			draw();
		});
		const syncPingRows = () => {
			for (const value of panel.querySelectorAll('.dx-server-latency')) {
				const label = latencyLabel(results.get(value.dataset.serverId), checking);
				if (value.textContent !== label)
					value.textContent = label;
			}
		};
		const setPingError = message => {
			ui.setError('server_ping', message);
			const container = panel.querySelector('.dx-server-ping-error');
			if (container)
				dom.content(container, ui.errors('server_ping'));
		};
		pingButton.addEventListener('click', async () => {
			if (checking)
				return;
			checking = true;
			setPingError();
			results.clear();
			const total = data.nodes.length;
			pingButton.setAttribute('aria-disabled', 'true');
			pingButton.textContent = 'Проверяем…';
			syncPingRows();
			const useResults = reply => {
				for (const [id, result] of Object.entries(reply.results ?? {}))
					results.set(id, result);
				const progress = results.size ? `Проверяем ${results.size}/${total}…` : 'Проверяем…';
				if (pingButton.textContent !== progress)
					pingButton.textContent = progress;
				syncPingRows();
			};

			try {
				let reply = await pingNode('');
				useResults(reply);
				for (let attempt = 0; reply.state === 'running' && attempt < total * 14 + 15; attempt++) {
					await new Promise(resolve => window.setTimeout(resolve, 1000));
					reply = await operation();
					if (reply.action !== 'server_ping') {
						reply = { state: 'unknown' };
						break;
					}
					useResults(reply);
				}
				if (reply.state !== 'done')
					setPingError(operationMessages[reply.state] ?? 'Не удалось завершить проверку серверов');
			} catch {
				setPingError('Не удалось получить результаты проверки');
			} finally {
				checking = false;
				pingButton.removeAttribute('aria-disabled');
				pingButton.textContent = 'Проверить';
				syncPingRows();
			}
		});
		retry.addEventListener('click', async () => {
			retry.disabled = true;
			panel.setAttribute('aria-busy', 'true');
			data = await fetchOverview();
			draw();
			panel.removeAttribute('aria-busy');
			retry.disabled = false;
		});
		ui.notify = message => {
			window.clearTimeout(toastTimer);
			toast.textContent = message;
			toastTimer = window.setTimeout(() => { toast.textContent = ''; }, 6000);
		};
		async function send(action, payload) {
			try {
				let reply = await manage(action, payload);
				for (let attempt = 0; reply.state === 'running' && attempt < (action === 'zapret_install' ? 840 : 190); attempt++) {
					await new Promise(resolve => window.setTimeout(resolve, 1000));
					try {
						reply = await operation();
					} catch (error) {
						if (action === 'panel_update' || action === 'zapret_install') continue;
						throw error;
					}
					if (reply.action !== action)
						return { state: 'unknown' };
				}
				return reply.state === 'running' ? { state: 'unknown' } : reply;
			} catch {
				return { state: 'unknown' };
			}
		}
		ui.run = async (action, payload, success, { refresh = true, key = action } = {}) => {
			if (ui.busy || applying)
				return null;
			ui.busy = true;
			pendingAction = key;
			ui.setError(key);
			if (action === 'panel_check')
				ui.panelChecked = false;
			draw();
			let reply = await send(action, payload);
			if (reply.services)
				ui.services = reply.services;
			if (reply.dns)
				ui.dns = reply.dns;
			if (reply.protection)
				ui.protection = reply.protection;
			const updated = refresh && await fetchOverview();
			if (updated)
				data = updated;
			if (['subscription_save', 'subscription_refresh', 'restore', 'reset'].includes(action) &&
				['done', 'restart_failed'].includes(reply.state)) {
				ui.subscriptionLink = null;
				ui.setError('subscription_link');
			}
			if (action === 'panel_check' && reply.state === 'done') {
				if (updated?.management)
					ui.panelChecked = true;
				else
					reply = { state: 'unknown', message: 'Не удалось прочитать результат проверки обновлений' };
			}
			ui.busy = false;
			pendingAction = null;
			if (reply.state === 'done' || reply.state === 'preview') {
				if (success)
					ui.notify(success);
			} else {
				ui.setError(key, reply.message || operationMessages[reply.state] || operationMessages.unknown);
			}
			draw();
			return reply;
		};
		ui.saveProxy = async payload => {
			if (payload.id && data.enabled && !await confirmDialog({
				title: 'Сохранить изменения прокси?',
				text: 'При изменении настроек PassWall2 перезапустится. Соединения прервутся на несколько секунд.',
				confirm: 'Сохранить'
			}))
				return;
			const editor = ui.proxyEdit;
			const reply = await ui.run('proxy_save', payload, 'Прокси сохранен', { key: 'proxy_save:' + payload.id });
			if (reply?.state === 'done' || reply?.state === 'restart_failed') {
				ui.proxyEdit = null;
				ui.proxyResults.delete(payload.id);
				draw();
			} else if (reply && editor?.id && ui.proxyEdit === editor) {
				ui.proxyEdit = data.proxies?.find(proxy => proxy.id === editor.id) ?? null;
				draw();
			}
		};
		ui.testProxy = async proxy => {
			const { id, revision } = proxy;
			ui.proxyResults.delete(id);
			const reply = await ui.run('proxy_test', { id, revision }, '', { refresh: false, key: 'proxy_test:' + id });
			if (reply?.proxy) {
				ui.proxyResults.set(id, reply.proxy);
				draw();
			}
		};
		ui.deleteProxy = async proxy => {
			if (!await confirmDialog({
				title: 'Удалить прокси?',
				text: proxy.name,
				confirm: 'Удалить',
				danger: true
			}))
				return;
			const reply = await ui.run('proxy_delete', { id: proxy.id, revision: proxy.revision }, 'Прокси удален',
				{ key: 'proxy_delete:' + proxy.id });
			if (reply?.state === 'done')
				ui.proxyResults.delete(proxy.id);
		};
		ui.setXrayDestination = async (enabled, input) => {
			const expected = data.xray.override_destination;
			input.checked = expected;
			if (data.enabled && !await confirmDialog({
				title: 'Изменить глобальную настройку Xray?',
				text: 'PassWall2 перезапустится. Соединения прервутся на несколько секунд.',
				confirm: 'Применить'
			}))
				return;
			await ui.run('xray_settings', { enabled, expected }, 'Настройка Xray сохранена');
		};
		ui.previewSubscription = async () => {
			ui.preview = null;
			const reply = await ui.run('subscription_preview', { url: ui.subscriptionUrl.trim() }, '', { refresh: false });
			if (reply?.state === 'preview') {
				ui.preview = reply;
				draw();
			}
		};
		ui.saveSubscription = async wizard => {
			if (!wizard && !await confirmDialog({
				title: 'Сохранить подписку?', text: 'Если список серверов изменится, VPN перезапустится.', confirm: 'Сохранить'
			}))
				return;
			const reply = await ui.run('subscription_save', { receipt: ui.preview?.receipt }, 'Подписка сохранена');
			if (reply?.state === 'done') {
				ui.preview = null;
				ui.subscriptionEditing = false;
				ui.subscriptionUrl = '';
				draw();
			}
		};
		ui.toggleVpn = async enabled => {
			if (!enabled && !await confirmDialog({
				title: 'Выключить VPN?', text: 'Сервисы с защитой от прямого доступа могут стать недоступны.',
				confirm: 'Выключить', danger: true
			})) {
				draw();
				return;
			}
			ui.run('vpn', { enabled, expected: data.enabled }, enabled ? 'VPN включен' : 'VPN выключен');
		};
		ui.configuration = wizard => {
			const custom = data.management.custom;
			return {
				profile: data.shunt?.id,
				revision: data.shunt?.shared?.revision,
				presets: data.management.presets.map(preset => {
					const enabled = preset.enabled || (wizard && preset.default && preset.owned);
					const strict = preset.enabled ? preset.strict : !!(wizard && preset.strict_default);
					const target = preset.target || (wizard && enabled && !strict ? sharedRoute : '');
					return { id: preset.id, enabled, strict, target, expected: preset.raw,
						expected_linked: preset.linked, expected_strict: preset.strict };
				}),
				domains: [...custom.domains],
				expected_domains: [...custom.domains],
				custom_expected: custom.raw,
				custom_expected_linked: custom.linked,
				custom_target: custom.target
			};
		};
		ui.editConfig = (edit, wizard) => {
			ui.configDraft ??= ui.configuration(wizard);
			edit(ui.configDraft);
			draw();
		};
		ui.validConfiguration = config => {
			const invalid = config.presets.some(preset => preset.enabled && (!preset.target ||
				(preset.strict && preset.target === sharedRoute))) || (config.domains.length && !config.custom_target);
			if (invalid) {
				ui.setError('rules', 'Выбери сервер для каждого включенного правила.');
				draw();
			}
			return !invalid;
		};
		ui.applyConfiguration = async wizard => {
			if (ui.busy || !data.shunt?.shared)
				return;
			const config = ui.configDraft ?? ui.configuration(wizard);
			if (!ui.validConfiguration(config))
				return;
			if (!wizard && data.enabled && !await confirmDialog({
				title: 'Сохранить правила?', text: 'VPN перезапустится, соединения прервутся на несколько секунд.',
				confirm: 'Сохранить'
			}))
				return;
			if (wizard && ([...config.presets.map(preset => preset.target), config.custom_target].includes(sharedRoute)) &&
				!data.shunt.shared.ready) {
				const shared = data.shunt.shared;
				const choice = shared.target ? { mode: shared.mode, target: shared.target } :
					{ mode: 'manual', target: data.nodes[0]?.id };
				if (!choice.target) {
					ui.setError('rules', 'В подписке нужен хотя бы один сервер.');
					draw();
					return;
				}
				ui.busy = true;
				pendingAction = 'rules';
				ui.setError('rules');
				draw();
				try {
					const reply = await applyRoutes(data.shunt.id, [], choice, shared.revision);
					if (!['saved', 'saved_no_restart', 'applied'].includes(reply.state))
						throw new Error('Shared route');
					data = await fetchOverview() ?? data;
					config.revision = data.shunt.shared.revision;
				} catch {
					ui.setError('rules', 'Не удалось настроить общий сервер.');
					return;
				} finally {
					ui.busy = false;
					pendingAction = null;
					if (errors.has('rules'))
						draw();
				}
			}
			const reply = await ui.run('rules', { ...config, wizard }, wizard ? '' : 'Правила сохранены');
			if (reply?.state === 'done') {
				ui.configDraft = null;
				if (wizard) {
					ui.wizardDone = true;
					await ui.run('checks', {}, 'Первая настройка завершена', { refresh: false, key: 'wizard_checks' });
				}
				draw();
			}
		};
		ui.showLogs = async (errors, background) => {
			try {
				const filterChanged = !!errors !== !!ui.onlyErrors;
				ui.onlyErrors = errors;
				const lines = (await readLogs(errors)).lines;
				const hadError = !background && errors.has('logs');
				if (hadError)
					ui.setError('logs');
				const log = panel.querySelector('.dx-log');
				if (!log || filterChanged || !ui.logs || hadError) {
					ui.logs = lines;
					draw();
					return;
				}
				if (lines.join('\n') === ui.logs.join('\n'))
					return;
				// Update in place so the scroll position survives; follow new lines only when already at the end.
				const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
				ui.logs = lines;
				log.textContent = lines.join('\n') || 'Журнал пуст';
				if (atEnd)
					log.scrollTop = log.scrollHeight;
				const copy = panel.querySelector('.dx-log-copy');
				if (copy)
					copy.disabled = ui.busy || !lines.length;
			} catch {
				if (!background) {
					ui.setError('logs', 'Не удалось прочитать журнал');
					draw();
				}
			}
		};
		// The log refreshes itself every 5 s while the Service tab is open and the page is visible.
		let logTimer = null;
		const syncLogTimer = () => {
			const open = activeTab === 'service' && !!data?.management && !data.management.setup && !ui.wizardDone;
			if (open && !logTimer) {
				ui.showLogs(ui.onlyErrors, true);
				logTimer = window.setInterval(() => {
					if (!document.hidden && !ui.busy)
						ui.showLogs(ui.onlyErrors, true);
				}, 5000);
			} else if (!open && logTimer) {
				window.clearInterval(logTimer);
				logTimer = null;
			}
		};
		ui.copyLog = async () => {
			const text = (ui.logs ?? []).join('\n');
			if (navigator.clipboard?.writeText) {
				try {
					await navigator.clipboard.writeText(text);
					return ui.notify('Журнал скопирован');
				} catch {}
			}
			const log = panel.querySelector('.dx-log');
			if (!log)
				return;
			const range = document.createRange();
			range.selectNodeContents(log);
			const selection = window.getSelection();
			selection.removeAllRanges();
			selection.addRange(range);
			ui.notify('Журнал выделен. Нажми Ctrl+C.');
		};
		ui.downloadBackup = async () => {
			if (!await confirmDialog({
				title: 'Скачать настройки VPN?',
				text: 'Файл содержит ссылку подписки, ключи VPN и пароли прокси. Храни его в закрытом месте.',
				confirm: 'Скачать'
			}))
				return;
			const result = await ui.run('backup', {}, '', { refresh: false });
			if (result?.state !== 'done')
				return;
			try {
				const { contents } = await manage('backup_read', {});
				if (!contents)
					throw new Error('Empty backup');
				const url = URL.createObjectURL(new Blob([contents], { type: 'text/plain' }));
				const anchor = E('a', { href: url, download: 'doxfie-passwall2.conf' });
				anchor.click();
				window.setTimeout(() => URL.revokeObjectURL(url), 1000);
				ui.notify('Резервная копия готова');
			} catch {
				ui.setError('backup', 'Не удалось скачать резервную копию');
				draw();
			}
		};
		window.addEventListener('hashchange', () => {
			if (window.location.hash !== '#servers')
				ui.proxyEdit = null;
			draw();
		});
		draw();
		if (L.hasViewPermission() && data?.management?.check_due)
			send('panel_cached', {}).then(async reply => {
				if (reply.state === 'done') {
					data = await fetchOverview() ?? data;
					draw();
				}
			});
		const version = initial?.management?.versions?.doxfie;
		const stylesheet = `${assets}/dashboard.css${version ? `?v=${encodeURIComponent(version)}` : ''}`;
		return E('div', { class: 'dx' }, [
			E('link', { rel: 'stylesheet', href: stylesheet }),
			E('div', { class: 'dx-shell' }, [
				heading, navigation, panel, bar, toast
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
