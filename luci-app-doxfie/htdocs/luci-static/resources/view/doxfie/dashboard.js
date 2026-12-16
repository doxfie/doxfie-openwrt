'use strict';
'require view';
'require rpc';
'require dom';

const overview = rpc.declare({
	object: 'luci.doxfie',
	method: 'overview',
	params: ['support_only'],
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
	geo_unavailable: 'Не удалось прочитать базы geo. Проверь геоданные и geoview в PassWall2.',
	geo_invalid_code: 'Код не найден в установленной базе geo или не удалось прочитать категорию.',
	list_restored: 'PassWall2 не запустился. Предыдущий список восстановлен.',
	invalid_url: 'Нужна ссылка подписки https://sub.doxfie.top/…',
	subscription_failed: 'Подписка не открылась или в ней нет серверов DoxfieVPN',
	subscription_device_limit: 'Достигнут лимит устройств. Освободите одно место в подписке и попробуйте снова',
	preview_expired: 'Срок проверки ссылки истек. Проверь ее еще раз',
	choose_shared: 'Сначала выбери и сохрани сервер по умолчанию на вкладке «Серверы»',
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
function confirmDialog({ title, text, confirm, danger, cancel = 'Отмена' }) {
	return new Promise(resolve => {
		const previous = document.activeElement;
		const cancelButton = E('button', { type: 'button', class: 'dx-modal-button' }, cancel);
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

function switchMotion(button) {
	if (!button?.animate || !window.matchMedia('(prefers-reduced-motion: no-preference)').matches)
		return null;
	const backgroundColor = getComputedStyle(button).backgroundColor;
	const transform = getComputedStyle(button.firstElementChild).transform;
	return updated => {
		const timing = { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' };
		const knob = updated.firstElementChild;
		for (const animation of [...updated.getAnimations(), ...knob.getAnimations()])
			animation.cancel();
		updated.animate([{ backgroundColor }, { backgroundColor: getComputedStyle(updated).backgroundColor }], timing);
		knob.animate([{ transform }, { transform: getComputedStyle(knob).transform }], timing);
	};
}

function presetSwitch(label, checked, onChange, disabled, id, protectionFor) {
	const button = E('button', {
		id, type: 'button', role: 'switch', class: 'dx-switch dx-switch-small',
		'aria-checked': String(!!checked),
		'aria-label': protectionFor ? label + ' — ' + protectionFor : label
	}, [E('span', { class: 'dx-switch-knob', 'aria-hidden': 'true' })]);
	button.disabled = !!disabled;
	button.addEventListener('click', async () => {
		const animate = switchMotion(button);
		await onChange(!checked);
		const updated = document.getElementById(id);
		if (!updated || updated === button)
			return;
		updated.focus({ preventScroll: true });
		animate?.(updated);
	});
	const control = E('div', { class: 'dx-preset-toggle' + (protectionFor ? ' dx-preset-protection' : '') }, [
		button, E('label', { class: 'dx-label', for: id }, label)
	]);
	if (!protectionFor)
		return control;

	const helpId = id + '-help';
	const help = E('span', { id: helpId, role: 'tooltip', class: 'dx-preset-help' },
		'Если VPN недоступен, сервис не сможет подключиться напрямую.');
	button.setAttribute('aria-describedby', helpId);
	control.append(help);
	const show = visible => help.classList.toggle('dx-preset-help-visible', visible);
	control.addEventListener('pointerenter', event => {
		if (event.pointerType !== 'touch')
			show(true);
	});
	control.addEventListener('pointerleave', () => {
		if (!button.matches(':focus-visible'))
			show(false);
	});
	button.addEventListener('focus', () => {
		if (button.matches(':focus-visible'))
			show(true);
	});
	button.addEventListener('blur', () => {
		if (!control.matches(':hover'))
			show(false);
	});
	control.addEventListener('keydown', event => {
		if (event.key === 'Escape' && help.classList.contains('dx-preset-help-visible')) {
			show(false);
			event.stopPropagation();
		}
	});
	return control;
}

function siteChoices(data, sharedAvailable, sharedLabel = defaultServerLabel) {
	return [
		...(sharedAvailable ? [[sharedRoute, sharedLabel]] : []),
		...data.nodes.map(node => [node.id, bridgeName(node)]),
		...(data.proxies ?? []).map(proxy => [proxy.id, proxy.name + ' · ' + proxyTypeName[proxy.kind]])
	];
}

function checkedServices(result, { enabled = true, vpnState, placeholder = '—', renderStatus } = {}) {
	const curlErrors = { 6: 'Ошибка DNS', 7: 'Нет соединения', 28: 'Таймаут', 35: 'Ошибка TLS' };
	const labels = {
		youtube: 'YouTube', telegram: 'Telegram', chatgpt: 'ChatGPT',
		instagram: 'Instagram', google: 'Поиск Google', gosuslugi: 'Госуслуги'
	};
	return Object.entries(labels).map(([id, label]) => {
		const check = result?.[id];
		const off = !enabled || vpnState === 'off' || check?.state === 'vpn_off';
		const notReady = vpnState === 'not_ready';
		const status = off ? 'VPN выключен' : notReady ? 'VPN не запущен' : !check ? placeholder :
			check.ok && Number.isFinite(check.ms) ? Math.round(check.ms) + ' мс' :
			check.exitcode ? curlErrors[check.exitcode] ?? 'Ошибка curl ' + check.exitcode :
			check.code ? 'HTTP ' + check.code : 'Нет ответа';
		return row(label, renderStatus?.(id, status) ?? status,
			dot(off || notReady || !check ? 'neutral' : check.ok ? 'good' : 'bad'));
	});
}

async function copyText(text, container) {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {}
	if (!container.isConnected)
		return false;
	const previous = document.activeElement;
	const field = E('textarea', { class: 'dx-sub-copy-status', readonly: '', tabindex: '-1' });
	field.value = text;
	container.append(field);
	try {
		field.focus({ preventScroll: true });
		field.select();
		return document.execCommand('copy');
	} catch {
		return false;
	} finally {
		field.remove();
		previous?.focus({ preventScroll: true });
	}
}

function subscriptionCopy(url, ui) {
	const status = E('span', { class: 'dx-sub-copy-status', role: 'status' });
	let timer;
	const copy = actionButton('', async () => {
		const copied = await copyText(url, copy.parentElement);
		if (!copy.isConnected)
			return;
		if (!copied) {
			ui.notify('Не удалось скопировать ссылку.');
			return;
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
	return [copy, status];
}

function subscriptionLinkRow(data, ui, canEdit, saveError) {
	const link = ui.subscriptionLink;
	const url = link?.url ?? '';
	const field = E('div', { class: 'dx-sub-field' });
	if (canEdit && ui.subscriptionEditing) {
		const input = E('input', {
			id: 'dx-sub-edit-input', type: 'text', inputmode: 'url', class: 'dx-input dx-sub-link',
			'aria-label': 'Ссылка подписки', autocomplete: 'off', spellcheck: 'false', placeholder: 'https://sub.doxfie.top/…'
		});
		input.value = ui.subscriptionUrl;
		input.readOnly = ui.busy;
		field.append(input);
		const changed = () => input.value.trim() && input.value.trim() !== url;
		const save = ui.action('subscription_save', 'Сохранить', ui.saveSubscription,
			ui.busy || !changed(), 'Сохраняем…', 'dx-apply');
		const cancel = actionButton('Отмена', ui.cancelSubscriptionEdit, ui.busy);
		if (saveError)
			input.setAttribute('aria-describedby', saveError.id);
		input.addEventListener('input', () => {
			ui.subscriptionUrl = input.value;
			save.disabled = !changed();
			if (saveError) {
				ui.setError('subscription_save');
				saveError.remove();
				input.removeAttribute('aria-describedby');
			}
		});
		input.addEventListener('keydown', event => {
			if (event.isComposing || ui.busy)
				return;
			if (event.key === 'Enter' && changed()) {
				event.preventDefault();
				save.click();
			} else if (event.key === 'Escape') {
				event.preventDefault();
				ui.cancelSubscriptionEdit();
			}
		});
		return E('div', { class: 'dx-row dx-sub-link-row dx-sub-editing' }, [
			field, E('div', { class: 'dx-sub-edit-actions' }, [cancel, save]), ...(saveError ? [saveError] : [])
		]);
	}
	const display = url || (link?.loading ? 'Загружаем…' : data.has_subscription ? '••••••••••••' : 'Не настроена');
	field.append(E('div', { class: 'dx-input dx-sub-link dx-sub-display' }, display));
	if (canEdit) {
		field.classList.add('dx-sub-editable');
		const edit = actionButton('', () => ui.startSubscriptionEdit(url), ui.busy || link?.loading, 'dx-retry dx-sub-edit');
		edit.dataset.dxAction = 'subscription_edit';
		edit.setAttribute('aria-label', 'Редактировать ссылку подписки');
		edit.title = 'Редактировать ссылку';
		field.append(edit);
	}
	return E('div', { class: 'dx-row dx-sub-link-row' }, [
		field, ...(url ? subscriptionCopy(url, ui) : []), ...(saveError ? [saveError] : [])
	]);
}

function refreshSubscriptionButton(ui, disabled) {
	return ui.action('subscription_refresh', 'Обновить сейчас',
		() => ui.run('subscription_refresh', {}, 'Подписка обновлена'), disabled, 'Обновляем…');
}

function openSubscription(data, ui) {
	const current = data.management.subscription;
	const canEdit = L.hasViewPermission();
	const canRefresh = canEdit && current.refreshable && data.has_subscription;
	const updated = current.updated ? new Date(current.updated * 1000) : null;
	const error = ui.errorMessage('subscription_save');
	const saveError = error ? E('div', {
		id: 'dx-sub-save-error', class: 'dx-help dx-sub-save-error', role: 'alert'
	}, error) : null;
	const rows = [
		subscriptionLinkRow(data, ui, canEdit, saveError),
		...ui.errors('subscription_link'),
		...(updated || canRefresh ? [E('div', { class: 'dx-row dx-sub-updated' }, [
			E('span', { class: 'dx-label dx-sub-updated-label' }, [
				E('span', {}, 'Обновлена'),
				updated ? E('time', { datetime: updated.toISOString() }, updated.toLocaleString('ru-RU')) : E('span', {}, '—')
			]),
			...(canRefresh ? [refreshSubscriptionButton(ui, ui.busy || ui.subscriptionEditing)] : [])
		])] : []),
		...ui.errors('subscription_refresh')
	];
	return section('Подписка', rows);
}

function subscriptionInput(ui) {
	const input = E('input', {
		class: 'dx-input', type: 'url', id: 'dx-sub-url',
		placeholder: 'https://sub.doxfie.top/…', autocomplete: 'off', spellcheck: 'false'
	});
	input.value = ui.subscriptionUrl;
	input.disabled = ui.busy;
	input.addEventListener('input', () => { ui.subscriptionUrl = input.value; });
	return input;
}

function wizardSubscription(ui, connected) {
	if (connected)
		return E('section', { class: 'dx-card dx-row dx-wizard-sub-connected' }, [
			E('span', { class: 'dx-label' }, 'Подписка подключена'),
			actionButton('Далее', () => ui.goToWizardStep(2), ui.busy, 'dx-apply')
		]);
	const input = subscriptionInput(ui);
	input.setAttribute('aria-describedby', 'dx-wizard-sub-hint');
	const next = ui.action('subscription_save', 'Далее', ui.connectSubscription, ui.busy, 'Подключаем…', 'dx-apply');
	next.disabled = ui.busy || !ui.subscriptionUrl.trim();
	input.addEventListener('input', () => { next.disabled = !input.value.trim(); });
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			if (!next.disabled)
				next.click();
		}
	});
	const error = ui.errorMessage('subscription_save');
	return E('section', { class: 'dx-card dx-wizard-field', 'aria-labelledby': 'dx-wizard-sub-label' }, [
		E('label', { id: 'dx-wizard-sub-label', for: 'dx-sub-url' }, 'Ссылка подписки'),
		E('p', { class: 'dx-help', id: 'dx-wizard-sub-hint' }, 'Скопируйте ссылку на подписку и вставьте её в поле ниже.'),
		E('div', { class: 'dx-wizard-sub-entry' }, [input, next]),
		...(error ? [E('div', { class: 'dx-action-error dx-help', role: 'alert' }, error)] : [])
	]);
}

function presetProtectionAvailable(preset) {
	return preset.protectable && (preset.id === 'claude' || preset.id === 'openai');
}

function proxyOverrideWarning(data, target, ui) {
	if (data.xray?.override_destination !== false || !data.proxies?.some(proxy => proxy.id === target))
		return [];
	const link = E('a', { href: '#servers' }, 'Настройка в «Личных прокси»');
	link.addEventListener('click', () => { ui.focusProxyOverride = true; });
	return [E('p', { class: 'dx-row dx-proxy-override-warning' }, [
		'Без замены адреса приложения, которые подключаются по IP, могут не работать через прокси. ', link
	])];
}

function presetRows(data, ui, wizard) {
	const view = ui.configDraft ?? ui.configuration(wizard);
	const disabled = ui.busy || !L.hasViewPermission();
	const rows = [];
	for (const preset of view.presets) {
		const current = data.management.presets.find(entry => entry.id === preset.id);
		const id = preset.id;
		const presetDisabled = disabled || !current.owned;
		const toggleId = 'dx-p-' + id;
		const toggle = presetSwitch(current.name, preset.enabled, async enabled => {
			if (id === 'github' && !enabled) {
				if (!await confirmDialog({
					title: 'Выключить GitHub и обновления роутера?',
					text: 'Обновления админки и пакетов скачиваются с GitHub. Если у провайдера GitHub медленный или недоступен, обновления перестанут скачиваться. Выключить?',
					confirm: 'Выключить', danger: true
				}) || ui.busy)
					return;
			}
			ui.editConfig(config => {
				const entry = config.presets.find(row => row.id === id);
				entry.enabled = enabled;
				if (enabled && !entry.target)
					entry.target = wizard || data.shunt?.shared?.ready ? sharedRoute : '';
			}, wizard);
		}, presetDisabled, toggleId);
		const invalid = ui.invalidPresets?.has(id);
		const protectedRow = presetProtectionAvailable(current);
		const controls = [toggle];
		if (preset.enabled && protectedRow) {
			const protectionId = 'dx-p-strict-' + id;
			controls.push(presetSwitch('Kill switch', preset.strict, strict => {
				ui.editConfig(config => {
					const entry = config.presets.find(row => row.id === id);
					entry.strict = strict;
					if ((strict && ['_direct', '_default'].includes(entry.target)) || (!strict && entry.target === '_blackhole'))
						entry.target = wizard || data.shunt?.shared?.ready ? sharedRoute : '';
				}, wizard);
			}, presetDisabled, protectionId, current.name));
		}
		if (preset.enabled) {
			const blocked = preset.strict && preset.target === '_blackhole';
			const values = siteChoices(data, wizard || !!data.shunt?.shared?.ready || preset.target === sharedRoute,
				'По умолчанию');
			if (preset.target === '_direct' || preset.target === '_default')
				values.unshift([preset.target, preset.target === '_direct' ? 'Напрямую' : 'Маршрут PassWall2']);
			if (blocked)
				values.unshift(['_blackhole', 'Доступ закрыт']);
			const selected = values.some(([value]) => value === preset.target) ? preset.target : '';
			const [serverLabel, select] = control('Сервер для ' + current.name, values, selected,
				target => ui.editConfig(config => { config.presets.find(row => row.id === id).target = target; }, wizard),
				presetDisabled, 'dx-p-target-' + id, 'Выбрать сервер');
			select.setAttribute('aria-label', serverLabel.textContent);
			select.title = (blocked ? 'Доступ закрыт. Выбери сервер.' : select.selectedOptions[0]?.textContent) ||
				serverLabel.textContent;
			select.classList.toggle('dx-preset-blocked', blocked);
			if (invalid)
				select.setAttribute('aria-invalid', 'true');
			controls.push(select);
		}
		rows.push(E('div', { class: 'dx-row dx-preset-row' + (protectedRow ? ' dx-preset-row-protected' : '') }, controls));
		if (preset.enabled && !wizard)
			rows.push(...proxyOverrideWarning(data, preset.target, ui));
	}
	return rows;
}

const listHostname = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/;

function listEntry(input) {
	const text = input.trim().toLowerCase();
	if (!text || text.length > 260)
		return null;
	if (/^(geoip|geosite):[a-z0-9][a-z0-9._!-]{0,63}$/.test(text))
		return text;
	const ip = /^([a-f0-9:.]+)(?:\/(\d{1,3}))?$/.exec(text);
	if (ip && ip[1].includes(':')) {
		try {
			const address = new URL('http://[' + ip[1] + ']').hostname.slice(1, -1);
			return ip[2] == null ? address : +ip[2] <= 128 ? address + '/' + +ip[2] : null;
		} catch { return null; }
	}
	if (ip && /^(\d{1,3}\.){3}\d{1,3}$/.test(ip[1]) &&
		ip[1].split('.').every(part => +part <= 255 && String(+part) === part)) {
		return ip[2] == null ? ip[1] : +ip[2] <= 32 ? ip[1] + '/' + +ip[2] : null;
	}
	const explicit = /^(domain|full):(.+)$/.exec(text);
	let host;
	try {
		if (explicit) {
			host = explicit[2];
		} else {
			const url = new URL(text.includes('://') ? text : 'https://' + text);
			if (url.username || url.password || !['http:', 'https:'].includes(url.protocol))
				return null;
			host = url.hostname.replace(/\.$/, '');
		}
	} catch { return null; }
	return host.length <= 253 && listHostname.test(host) ? (explicit?.[1] ?? 'domain') + ':' + host : null;
}

function listTag(entry, remove, disabled) {
	const category = /^(geosite|geoip|full):/.exec(entry);
	const address = /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d+)?$|^[0-9a-f]*:[0-9a-f:]+(?:\/\d+)?$/i.test(entry);
	const kind = category?.[1] || (address ? 'ip' : '');
	const value = category ? entry.slice(category[0].length) : entry.replace(/^domain:/, '');
	const button = actionButton('×', remove, disabled, 'dx-list-tag-remove');
	button.setAttribute('aria-label', 'Удалить ' + entry.replace(/^domain:/, ''));
	return E('div', { class: 'dx-list-tag' }, [
		E('span', { class: 'dx-list-tag-value' }, kind ? [
			E('span', { 'data-kind': kind }, address ? 'IP' : category[0]), ' ', value
		] : value),
		button
	]);
}

// Keep the document tall enough to avoid scroll clamping at the bottom of the page.
// Release the temporary space as the user scrolls back up.
function holdListPosition(card) {
	const section = card.closest('.dx-section');
	const root = document.scrollingElement;
	const slack = root.scrollHeight - root.clientHeight - root.scrollTop;
	if (slack >= card.offsetHeight)
		return;
	section.releaseListSpace?.();
	const top = section.getBoundingClientRect().top + root.scrollTop;
	let height = Math.max(0, root.scrollTop + root.clientHeight - top);
	const reserve = () => {
		const next = root.scrollTop + root.clientHeight - top;
		if (!section.isConnected || next <= section.lastElementChild.offsetHeight) {
			section.releaseListSpace();
		} else if (next < height) {
			height = next;
			section.style.minHeight = height + 'px';
		}
	};
	section.releaseListSpace = () => {
		section.style.minHeight = '';
		window.removeEventListener('scroll', reserve);
		delete section.releaseListSpace;
	};
	section.style.minHeight = height + 'px';
	window.addEventListener('scroll', reserve, { passive: true });
}

function listCard(data, ui, list) {
	const original = data.management.lists.find(item => item.id === list.id);
	const key = list.id || 'new';
	const action = 'list:' + key;
	const draft = ui.listDrafts.get(key);
	const current = draft ?? list;
	const view = ui.listView.get(key) ?? { search: '', input: '', open: false };
	ui.listView.set(key, view);
	const disabled = ui.busy || !L.hasViewPermission();
	const choices = siteChoices(data, !current.strict && !!data.shunt?.shared?.ready);
	if (current.target === '_blackhole')
		choices.unshift(['_blackhole', 'Доступ закрыт']);
	if (current.target === '_direct' || current.target === '_default')
		choices.unshift([current.target, current.target === '_direct' ? 'Напрямую' : 'По умолчанию']);
	if (current.target && !choices.some(([id]) => id === current.target))
		choices.push([current.target, 'Сервер недоступен']);
	const unsaved = E('span', { class: 'dx-list-draft' }, 'Не сохранено');
	const count = E('span', { class: 'dx-help dx-list-count' }, 'Записей: ' + current.entries.length);
	const card = E('div', { class: 'dx-list-card' });
	const edit = (change, redraw = true) => {
		const next = ui.listDrafts.get(key) ?? {
			...current, entries: [...current.entries], revision: data.management.lists_revision
		};
		change(next);
		// Editing the last match must not hide the card before the draft can be saved.
		const query = ui.listQuery?.trim().toLowerCase();
		if (query && !matchesList(next, query))
			ui.listQuery = '';
		if (original && next.name === original.name && next.target === original.target &&
			next.entries.length === original.entries.length && next.entries.every((entry, i) => entry === original.entries[i]))
			ui.listDrafts.delete(key);
		else
			ui.listDrafts.set(key, next);
		if (redraw)
			ui.draw();
	};
	const field = E('div', { class: 'dx-sub-field dx-list-name' });
	const titleId = 'dx-list-name-' + key;
	const display = E('span', { class: 'dx-sub-display' });
	const pencil = actionButton('', () => startEdit(true), disabled, 'dx-retry dx-sub-edit');
	pencil.title = 'Редактировать название списка';
	pencil.setAttribute('aria-label', pencil.title);
	const showName = () => {
		display.textContent = (ui.listDrafts.get(key) ?? list).name || 'Новый список';
		field.replaceChildren(display, ...(L.hasViewPermission() ? [pencil] : []));
		target.setAttribute('aria-label', 'Сервер для списка «' + display.textContent + '»');
		toggle.setAttribute('aria-label', 'Записи списка «' + display.textContent + '»');
	};
	const startEdit = focus => {
		const previous = (ui.listDrafts.get(key) ?? list).name;
		const title = E('input', { class: 'dx-input', placeholder: 'Название списка', id: titleId,
			maxlength: 40, 'aria-label': 'Название списка', autocomplete: 'off', spellcheck: 'false' });
		title.value = previous;
		title.disabled = disabled;
		title.addEventListener('input', () => {
			edit(next => { next.name = title.value; }, false);
			syncTools();
		});
		title.addEventListener('blur', showName, { once: true });
		title.addEventListener('keydown', event => {
			if (event.isComposing || !['Enter', 'Escape'].includes(event.key))
				return;
			event.preventDefault();
			if (event.key === 'Escape') {
				edit(next => { next.name = previous; }, false);
				syncTools();
			}
			title.blur();
			pencil.focus({ preventScroll: true });
		});
		field.replaceChildren(title);
		if (focus) {
			title.focus({ preventScroll: true });
			title.setSelectionRange(title.value.length, title.value.length);
		}
	};

	const input = E('textarea', { class: 'dx-input dx-list-input', rows: 2,
		placeholder: 'example.com, geosite:youtube, 192.0.2.0/24', 'aria-label': 'Записи списка' });
	input.value = view.input;
	input.disabled = disabled;
	input.addEventListener('input', () => { view.input = input.value; input.setCustomValidity(''); });
	const add = () => {
		const values = view.input.trim().split(/[\s,]+/).filter(Boolean);
		const entries = values.map(listEntry);
		if (!entries.length || entries.includes(null) || new Set([...current.entries, ...entries]).size > 500) {
			input.setCustomValidity('Проверь записи. В списке может быть до 500 записей.');
			input.reportValidity();
			return;
		}
		view.input = '';
		view.search = '';
		edit(next => { next.entries = [...new Set([...next.entries, ...entries])]; });
	};
	const search = E('input', { class: 'dx-input', type: 'search', placeholder: 'Поиск',
		'aria-label': 'Поиск по списку', value: view.search });
	const entries = E('div', { class: 'dx-list-entries' });
	const drawEntries = () => {
		const query = view.search.trim().toLowerCase();
		const filtered = current.entries.filter(entry => entry.toLowerCase().includes(query));
		count.textContent = query ? `${filtered.length} из ${current.entries.length}` : `Записей: ${current.entries.length}`;
		dom.content(entries, [
			...filtered.map(entry => listTag(entry,
				() => edit(next => { next.entries = next.entries.filter(value => value !== entry); }), disabled)),
			...(query && !filtered.length ? [E('span', { class: 'dx-help' }, 'Совпадений нет')] : [])
		]);
	};
	search.addEventListener('input', () => { view.search = search.value; drawEntries(); });
	if (view.open)
		drawEntries();
	const [, target] = control('Сервер', choices, current.target,
		value => edit(next => { next.target = value; }), disabled, 'dx-list-target-' + key, 'Выбрать сервер');
	const save = (remove, acceptRestart = false) => {
		const next = ui.listDrafts.get(key) ?? current;
		return ui.saveList({ ...next, id: list.id, name: next.name.trim(), remove, accept_restart: acceptRestart,
			revision: next.revision ?? data.management.lists_revision }, action, key);
	};
	const saveButton = ui.action(action, 'Сохранить список', () => save(false), disabled, 'Сохраняем…', 'dx-apply');
	const cancelButton = actionButton('Отменить', () => {
		ui.listDrafts.delete(key);
		ui.listView.delete(key);
		ui.setError(action);
		ui.draw();
	}, disabled);
	const tools = E('div', { class: 'dx-row dx-list-tools' }, [
		saveButton, cancelButton,
		...(list.id ? [actionButton('Удалить список', async () => {
			const restart = !!data.enabled;
			if (await confirmDialog({ title: 'Удалить список?', text: restart ?
				'VPN перезапустится, соединения прервутся на несколько секунд.' : original.name,
				confirm: 'Удалить', danger: true }))
				save(true, restart);
		}, disabled, 'dx-retry dx-danger dx-list-delete')] : [])
	]);
	const syncTools = () => {
		const dirty = ui.listDrafts.has(key);
		unsaved.hidden = saveButton.hidden = cancelButton.hidden = !dirty;
		const parent = dirty ? card : content;
		if (tools.parentElement !== parent)
			parent.append(tools);
		saveButton.disabled = disabled || !(ui.listDrafts.get(key)?.name.trim());
	};
	const content = E('div', { class: 'dx-list-content' }, [
		...(current.entries.length > 10 || view.search ? [E('div', { class: 'dx-row dx-list-search' }, [search])] : []),
		entries,
		E('div', { class: 'dx-row dx-list-add' }, [input, actionButton('Добавить', add, disabled)]),
		...(current.strict ? [E('p', { class: 'dx-note' }, 'Пока VPN включен, недоступный сервер закрывает доступ по этому списку.')] : []),
		...(ui.listWarnings.get(key)?.items ?? []).map(warning => E('p', { class: 'dx-note', role: 'status' },
			warning.value.replace(/^domain:/, '') + ' уже входит в правило «' + warning.name + '».')),
		...(ui.listWarnings.get(key)?.partial ? [E('p', { class: 'dx-note', role: 'status' },
			'Часть категорий не удалось сверить. Отдельный адрес можно проверить выше.')] : [])
	]);
	const body = E('div', { class: 'dx-list-body', id: 'dx-list-body-' + key }, [content]);
	const toggle = actionButton('', () => {
		if (view.open)
			holdListPosition(card);
		view.open = !view.open;
		if (view.open && !entries.childElementCount)
			drawEntries();
		syncOpen();
	}, false, 'dx-list-toggle');
	toggle.setAttribute('aria-controls', body.id);
	toggle.append(E('span', { class: 'dx-chevron', 'aria-hidden': 'true' }));
	const syncOpen = () => {
		toggle.setAttribute('aria-expanded', String(view.open));
		body.inert = !view.open;
		count.textContent = view.open && view.search.trim()
			? entries.querySelectorAll('.dx-list-tag').length + ' из ' + current.entries.length
			: 'Записей: ' + current.entries.length;
		syncTools();
	};
	card.append(E('div', { class: 'dx-row dx-list-head' }, [
		E('div', { class: 'dx-list-caption' }, [field, count, unsaved]), target, toggle
	]), ...proxyOverrideWarning(data, current.target, ui), body, ...ui.errors(action));
	showName();
	if (!list.id && !current.name && L.hasViewPermission())
		startEdit(false);
	syncOpen();
	return card;
}

function geoCheck(data, ui) {
	const result = ui.geoResult;
	const disabled = ui.busy || !L.hasViewPermission();
	const input = E('input', { class: 'dx-input', value: ui.geoInput,
		placeholder: 'Домен, IP, geosite: или geoip:', 'aria-label': 'Домен, IP или код категории' });
	input.disabled = disabled;
	input.addEventListener('input', () => { ui.geoInput = input.value; input.setCustomValidity(''); });
	const lookup = (value, offset = 0, search = '') => {
		const entry = listEntry(value);
		if (!entry || entry.startsWith('full:') || entry.includes('/')) {
			input.setCustomValidity('Введи домен, IP-адрес или код категории.');
			input.reportValidity();
			return;
		}
		ui.geoInput = value;
		ui.run('geo_lookup', { value: entry, offset, search }, '', { refresh: false, key: 'geo_lookup' });
	};
	input.addEventListener('keydown', event => {
		if (event.key === 'Enter') {
			event.preventDefault();
			lookup(input.value);
		}
	});
	const rows = [E('div', { class: 'dx-row dx-search-tools' }, [
		input, ui.action('geo_lookup', 'Проверить', () => lookup(input.value), disabled, 'Проверяем…')
	]), ...ui.errors('geo_lookup')];
	const selectList = value => {
		const lists = data.management.lists;
		const options = [['new', 'Новый список'], ...lists.map(list => [list.id, list.name])];
		const fields = control('Добавить в список', options, lists[0]?.id ?? 'new', () => {},
			disabled, 'dx-geo-list');
		return E('div', { class: 'dx-row dx-list-tools' }, [...fields, actionButton('Добавить', () => {
			ui.addEntryToList(fields[1].value, value);
		}, disabled)]);
	};
	if (result?.category) {
		const search = E('input', { class: 'dx-input', type: 'search', value: result.search,
			placeholder: 'Поиск по категории', 'aria-label': 'Поиск по категории' });
		const applySearch = () => lookup(result.category, 0, search.value);
		search.disabled = disabled;
		search.addEventListener('keydown', event => {
			if (event.key === 'Enter') {
				event.preventDefault();
				applySearch();
			}
		});
		rows.push(row(result.category, new Intl.NumberFormat('ru').format(result.total) + ' записей'));
		rows.push(E('div', { class: 'dx-row' }, [search, actionButton('Найти', applySearch, disabled)]));
		if (result.matched > 50 || result.offset) {
			rows.push(E('div', { class: 'dx-row dx-list-tools' }, [
				actionButton('Назад', () => lookup(result.category, result.offset - 50, result.search), disabled || result.offset === 0),
				E('span', { class: 'dx-value' }, result.offset + 1 + '–' + (result.offset + result.entries.length) +
					' из ' + result.matched),
				actionButton(result.offset ? 'Далее' : 'Показать остальные', () =>
					lookup(result.category, result.offset + 50, result.search), disabled || result.offset + 50 >= result.matched)
			]));
		}
		rows.push(selectList(result.category));
		rows.push(...result.entries.map(entry => row(entry, '')));
		if (!result.entries.length)
			rows.push(row('Совпадений нет', ''));
	} else if (result?.route) {
		const route = result.route;
		const via = data.proxies?.some(proxy => proxy.id === route.target) ? 'Через прокси «' + route.name + '»' :
			route.kind === 'node' || route.kind === 'auto' ? 'Через сервер «' + route.name + '»' :
			route.kind === 'disabled' ? 'VPN выключен' : route.kind === 'unknown' ? 'Маршрут не определен' :
			route.kind === 'blocked' ? 'Доступ закрыт' : route.rule ? 'Напрямую' : 'Напрямую по умолчанию';
		const source = { list: 'Список', preset: 'Пресет', passwall: 'Правило PassWall2' }[route.source];
		rows.push(row(result.value, via));
		rows.push(...proxyOverrideWarning(data, route.target, ui));
		if (route.rule)
			rows.push(row(source + ' «' + route.rule + '»', route.entry?.replace(/^domain:/, '') ?? ''));
		if (route.conditional)
			rows.push(E('p', { class: 'dx-note' }, 'Маршрут может зависеть от IP после DNS, устройства, порта или протокола.'));
		if (result.categories.length)
			rows.push(E('div', { class: 'dx-row dx-list-tools' }, result.categories.map(category =>
				actionButton(category, () => lookup(category), disabled))));
		if (!route.rule)
			rows.push(selectList(listEntry(result.value)));
	}
	return section('Проверка маршрута и geo', rows);
}

function matchesList(list, query) {
	return list.name.toLowerCase().includes(query) || list.entries.some(entry => entry.toLowerCase().includes(query));
}

function listsSection(data, ui) {
	const lists = data.management.lists;
	const create = ui.listDrafts.get('new');
	const cards = lists.map(list => listCard(data, ui, list));
	const search = E('input', { class: 'dx-input', type: 'search', placeholder: window.matchMedia('(max-width: 440px)').matches ? 'Поиск' : 'Поиск по спискам',
		'aria-label': 'Поиск по названиям и записям всех списков' });
	search.value = ui.listQuery ?? '';
	const empty = E('p', { class: 'dx-note', role: 'status' }, 'Совпадений нет');
	const filter = () => {
		ui.listQuery = search.value;
		const query = search.value.trim().toLowerCase();
		cards.forEach((card, i) => {
			const list = ui.listDrafts.get(lists[i].id) ?? lists[i];
			card.hidden = !!query && !matchesList(list, query);
		});
		empty.hidden = !query || cards.some(card => !card.hidden);
	};
	search.addEventListener('input', filter);
	filter();
	return [section('Свои списки', [
		E('div', { class: 'dx-row dx-search-tools' }, [
			...(lists.length ? [search] : [E('span', { class: 'dx-help dx-check-summary' }, 'Списков пока нет')]),
			actionButton('Новый список', () => ui.addEntryToList('new', null), ui.busy || !!create || !L.hasViewPermission(), 'dx-retry dx-list-new')
		]),
		...(lists.length ? [E('p', { class: 'dx-note' }, 'Действует первое совпадение в порядке PassWall2. При сохранении строгие пресеты поднимаются выше.')] : []),
		...(create ? [listCard(data, ui, create)] : []),
		empty, ...cards
	])];
}

function panelUpdate(management, ui, disabled) {
	const update = management.update;
	if (!update)
		return [
			...(ui.panelChecked ? [E('p', { class: 'dx-update', role: 'status' }, 'Установлена последняя версия')] : []),
			...ui.errors('panel_update')
		];

	const history = update.history ?? [];
	const releases = [update, ...history].filter(release => release.changes.length);
	const details = E('details', {}, [
		E('summary', {}, 'Что изменится'),
		...releases.map(release => E('div', { class: 'dx-update-release' }, [
			...(history.length ? [E('h3', {}, release.version)] : []),
			E('ul', {}, release.changes.map(change => E('li', {}, change)))
		]))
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
		...(releases.length ? [details] : []),
		E('div', {}, [ui.action('panel_update', 'Обновить', async () => {
			const reply = await ui.run('panel_update', { version: update.version }, '');
			if (reply?.state === 'done') {
				const slot = document.querySelector('.dx-update-slot:not([hidden])');
				await Promise.allSettled((slot?.getAnimations({ subtree: true }) ?? []).map(animation => animation.finished));
				window.location.reload();
			}
		}, disabled, 'Обновляем…')]),
		...ui.errors('panel_update')
	])];
}

function updateSchedule({ auto_updates: sources, subscription, router_clock: clock }, ui, disabled) {
	const items = ui.updateDraft ?? Object.fromEntries(Object.entries(sources).map(([id, source]) =>
		[id, { enabled: source.enabled, scheduled: source.scheduled }]));
	const labels = { subscription_refresh: 'Подписка', presets_sync: 'Пресеты', geo: 'Базы сайтов' };
	const rows = Object.entries(labels).map(([id, label]) => {
		const item = items[id];
		const source = sources[id];
		const time = E('input', { class: 'dx-input', type: 'time', 'aria-label': 'Время обновления: ' + label });
		const toggle = E('input', { type: 'checkbox', 'aria-label': 'Автообновление: ' + label });
		const title = E('span', {}, label);
		time.value = item.scheduled;
		time.disabled = disabled || !item.enabled;
		toggle.checked = item.enabled;
		toggle.disabled = disabled;
		toggle.addEventListener('change', () => {
			item.enabled = toggle.checked;
			time.disabled = !item.enabled;
			ui.updateDraft = items;
		});
		time.addEventListener('change', () => {
			item.scheduled = time.value;
			ui.updateDraft = items;
		});
		const last = source.last;
		const outcome = last?.state === 'done' ? 'успешно' : last?.state === 'conflict' ? 'есть несохранённые настройки' : 'ошибка';
		const canImport = id === 'subscription_refresh' && !source.ready && subscription.refreshable;
		const hint = !source.ready && !canImport ? 'Сначала добавь подписку' :
			source.native ? 'Сейчас по расписанию PassWall2' : '';
		return E('div', { class: 'dx-row dx-schedule-row' }, [
			title, time, toggle,
			E('span', { class: 'dx-help dx-schedule-history' }, [
				last ? `${last.date} · ${last.automatic ? 'авто' : 'вручную'} · ${outcome}` : 'Попыток пока не было',
				...(hint ? [E('span', {}, hint)] : [])
			]),
			...(canImport ? [E('div', { class: 'dx-schedule-import' }, refreshSubscriptionButton(ui, disabled))] : [])
		]);
	});
	const save = ui.action('updates_save', 'Сохранить расписание', async () => {
		for (const item of Object.values(items)) {
			if (!item.scheduled) {
				ui.setError('updates_save', 'Укажи время для каждого обновления.');
				ui.draw();
				return;
			}
		}
		const reply = await ui.run('updates_save', { items }, 'Расписание сохранено');
		if (reply?.state === 'done') {
			ui.updateDraft = null;
			ui.draw();
		}
	}, disabled, 'Сохраняем…');
	return section('Автоматические обновления', [
		...rows,
		...ui.errors('subscription_refresh', 'updates_save'),
		E('div', { class: 'dx-row dx-schedule-actions' }, [
			E('span', { class: 'dx-help' }, clock?.zone ?
				'Ежедневно по времени роутера (' + clock.zone + ')' : 'Ежедневно по времени роутера'),
			save
		])
	]);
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
			E('div', { class: 'dx-row dx-service-grid' }, [
				make('Перезапустить VPN', 'restart', 'VPN перезапущен', 'Перезапускаем…', {
					title: 'Перезапустить VPN?', text: 'Соединения прервутся на несколько секунд.', confirm: 'Перезапустить'
				}),
				make('Проверить обновления', 'panel_check', '', 'Проверяем…'),
				make('Обновить базы сайтов', 'geo', 'Обновление баз завершилось', 'Обновляем…'),
				make('Обновить пресеты', 'presets_sync', 'Пресеты проверены', 'Проверяем…')
			]),
			...ui.errors('restart', 'geo', 'panel_check', 'presets_sync'),
			...panelUpdate(data.management, ui, disabled)
		]),
		...(data.management.auto_updates ? [updateSchedule(data.management, ui, disabled)] : []),
		section('Zapret', [
			...(data.management.zapret_installed ? [
				row('Состояние', data.zapret ? 'Запущен' : 'Остановлен', dot(data.zapret ? 'good' : 'neutral'))
			] : [
				E('p', { class: 'dx-row dx-help dx-zapret-intro' }, 'Помогает открывать заблокированные сайты без VPN.'),
				E('div', { class: 'dx-row' }, [
					make('Установить Zapret', 'zapret_install', 'Zapret установлен', 'Устанавливаем…')
				])
			]),
			...ui.errors('zapret_install'),
			...(data.management.zapret_page ? [linkRow('Открыть Zapret Manager', L.url('admin', 'services', data.management.zapret_page))] : []),
			...(data.zapret ? [
				row('Исключения DoxfieVPN в Zapret', data.management.zapret_excluded ? 'Добавлены' : 'Проверь настройки')
			] : [])
		]),
		...(data.support ? [supportCard(data.support, ui)] : []),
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
const defaultServerLabel = 'Сервер по умолчанию';
const sitesAndServicesLabel = 'Сайты и сервисы';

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

function vpnSwitch(onChange) {
	const button = E('button', {
		type: 'button', role: 'switch', class: 'dx-switch', 'aria-label': 'VPN',
		'data-dx-action': 'vpn_toggle'
	}, [E('span', { class: 'dx-switch-knob', 'aria-hidden': 'true' })]);
	button.addEventListener('click', () => {
		if (button.getAttribute('aria-disabled') !== 'true')
			onChange(button.getAttribute('aria-checked') !== 'true');
	});
	return button;
}

function supportSeconds(support) {
	return support.mode === 'temporary' && support.state === 'open' && Number.isFinite(support.expires) ?
		Math.max(0, Math.ceil(support.expires - Date.now() / 1000)) : null;
}

function supportRemaining(seconds) {
	if (!seconds)
		return '';
	const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
	const remainder = String(seconds % 60).padStart(2, '0');
	return `Осталось ${Math.floor(seconds / 3600)}:${minutes}:${remainder}`;
}

function supportStatus(support, seconds = supportSeconds(support)) {
	if (!support.available && support.mode === 'off')
		return 'Недоступен в этой сборке';
	if (support.state === 'open') {
		if (support.mode === 'permanent')
			return 'Открыт постоянно';
		return seconds === 0 ? 'Срок истек' : 'Доступ открыт';
	}
	return {
		off: 'Доступ закрыт',
		connecting: 'Подключается…',
		pending: 'Ждет подтверждения поддержки',
		clock: 'Ждет синхронизации времени',
		network: 'Сервер поддержки недоступен',
		host_key: 'Не совпал ключ сервера',
		forward: 'Сервер отклонил порт',
		local_ssh: 'Локальный SSH не запустился',
		firewall: 'Не удалось настроить прямой маршрут'
	}[support.state] ?? 'Не удалось проверить доступ';
}

function supportCopy(code, ui, disabled) {
	const feedback = E('span', { class: 'dx-sub-copy-status', role: 'status' });
	const icon = E('img', { src: `${assets}/copy.svg`, width: 14, height: 14, alt: '' });
	let timer;
	const copy = actionButton([
		E('code', {}, code),
		E('span', { class: 'dx-support-copy-icon', 'aria-hidden': 'true' }, icon)
	], async () => {
		if (!await ui.copySupportKey() || !copy.isConnected)
			return;
		icon.src = `${assets}/check.svg`;
		feedback.textContent = 'Публичный ключ скопирован';
		window.clearTimeout(timer);
		timer = window.setTimeout(() => {
			icon.src = `${assets}/copy.svg`;
			feedback.textContent = '';
		}, 1500);
	}, disabled, 'dx-retry dx-support-copy');
	copy.dataset.dxAction = 'support_copy';
	copy.setAttribute('aria-label', 'Копировать публичный ключ');
	copy.title = 'Копировать публичный ключ';
	return [copy, feedback];
}

function supportModes(support, ui, readOnly) {
	const options = [['off', 'Выключен'], ['temporary', 'На 2 часа'], ['permanent', 'Постоянно']];
	return E('div', { class: 'dx-support-modes', role: 'group', 'aria-label': 'Режим доступа для поддержки',
		'aria-busy': String(!!ui.supportBusy) }, options.map(([value, label]) => {
		const button = actionButton(label, () => {
			if (value !== support.mode)
				ui.setSupport(value);
		}, readOnly || (!support.available && value !== 'off'), 'dx-support-segment');
		button.dataset.dxAction = `support_mode_${value}`;
		button.setAttribute('aria-pressed', String(value === support.mode));
		if (ui.supportBusy)
			button.setAttribute('aria-disabled', 'true');
		return button;
	}));
}

function statusTransition(previous, value) {
	if (previous == null || previous === value || !window.matchMedia('(prefers-reduced-motion: no-preference)').matches)
		return value;
	const outgoing = E('span', { class: 'dx-check-outgoing', 'aria-hidden': 'true' }, previous);
	outgoing.addEventListener('animationend', () => outgoing.remove(), { once: true });
	return E('span', { class: 'dx-check-swap' }, [outgoing, E('span', { class: 'dx-check-incoming' }, value)]);
}

function supportCard(support, ui, previousStatus) {
	const readOnly = !L.hasViewPermission();
	const seconds = supportSeconds(support);
	const status = supportStatus(support, seconds);
	const card = section('Доступ для поддержки', [
		E('div', { class: 'dx-row dx-support-header' }, [
			E('span', { class: 'dx-support-state' }, [
				E('span', { class: `dx-dot${support.state === 'open' && seconds !== 0 ? ' dx-good' : ''}`,
					'aria-hidden': 'true', 'data-dx-support-dot': '' }),
				E('span', { 'data-dx-support-status': status, role: 'status' }, statusTransition(previousStatus, status)),
				E('span', { class: 'dx-value dx-support-timer', 'data-dx-support-timer': '' }, supportRemaining(seconds))
			]),
			supportModes(support, ui, readOnly)
		]),
		E('div', { class: 'dx-row dx-support-key-row' }, [
			E('span', { class: 'dx-label' }, 'Код для поддержки'),
			...(support.code ? supportCopy(support.code, ui, readOnly || ui.supportBusy) : [
				E('span', { class: 'dx-value', 'aria-label': 'Код недоступен' }, '—')
			])
		]),
		...(support.code ? [
			E('p', { class: 'dx-note' },
				'Отправь публичный ключ в поддержку для регистрации роутера.')
		] : []),
		...ui.errors('support')
	]);
	card.dataset.dxSupportCard = '';
	return card;
}

function needsProtectionCheck(data) {
	return !!data.management && !data.management.strict &&
		data.management.presets.some(preset => preset.strict && preset.enabled);
}

function home(data, ui) {
	const pending = ui.pending('vpn');
	const failed = !data.running && (data.enabled || ui.vpnStartFailed);
	const [status, color] = pending ? [ui.vpnTarget ? 'Запускаем VPN…' : 'Выключаем VPN…', 'neutral'] :
		data.running && data.enabled ? ['VPN работает', 'good'] :
		failed ? ['VPN не запустился', 'bad'] : ['VPN выключен', 'neutral'];
	const title = statusTransition(ui.vpnStatus, status);
	ui.vpnStatus = status;
	if (data.management) {
		ui.vpnSwitch ??= vpnSwitch(enabled => ui.toggleVpn(enabled));
		const checked = String(pending ? ui.vpnTarget : data.enabled && data.running);
		if (ui.vpnSwitch.isConnected && ui.vpnSwitch.getAttribute('aria-checked') !== checked)
			ui.animateVpnSwitch = switchMotion(ui.vpnSwitch);
		ui.vpnSwitch.setAttribute('aria-checked', checked);
		ui.vpnSwitch.setAttribute('aria-disabled', String(ui.busy || !L.hasViewPermission()));
	}
	const checkBlocked = data.enabled ?
		(data.running ? '' : 'VPN не запустился. Включи его тумблером, чтобы проверить сервисы.') :
		'VPN выключен. Включи его, чтобы проверить сервисы.';
	const support = data.support;
	const protectionWarning = needsProtectionCheck(data);
	const state = section('Состояние', [
		...(support ? [E('a', { class: 'dx-row dx-link-row', href: '#service',
			'data-dx-support-home': '', hidden: support.mode === 'off' ? '' : null }, [
			E('span', { class: 'dx-label' }, 'Доступ для поддержки'),
			E('span', { class: 'dx-value dx-support-timer', 'data-dx-support-home-status': '' },
				supportRemaining(supportSeconds(support)) || supportStatus(support)),
			E('span', { class: 'dx-chevron', 'aria-hidden': 'true' })
		])] : []),
		...(protectionWarning ? [row('Защита от прямого доступа', 'Требует проверки', dot('bad'))] : [])
	]);
	state.dataset.dxHomeState = '';
	state.hidden = !protectionWarning && (!support || support.mode === 'off');
	return [
		E('section', { class: 'dx-card dx-hero' }, [
			E('div', { class: 'dx-hero-status' }, [
				dot(color), E('h1', {}, [E('span', { role: 'status' }, title)]),
				...(data.management ? [ui.vpnSwitch] : [])
			]),
			...(failed && !pending && data.management && L.hasViewPermission() ? [
				E('div', { class: 'dx-row dx-help' }, 'Включи VPN тумблером, чтобы попробовать снова.')
			] : []),
			...ui.errors('vpn')
		]),
		data.management ? openSubscription(data, ui) : section('Подписка', [
			row('Ссылка', data.has_subscription ? '••••••••••••' : 'Не настроена'),
			linkRow(data.has_subscription ? 'Изменить подписку в PassWall2' : 'Добавить подписку в PassWall2',
				`${passwall}/node_subscribe`)
		]),
		...(data.management ? [section('Проверка сервисов с роутера', [
			E('div', { class: 'dx-row dx-check-intro' }, [
				E('span', { class: 'dx-help dx-check-summary' }, checkBlocked ||
					'Проверяет доступность сервисов с роутера и показывает время ответа.'),
				ui.action('checks', 'Проверить', () => ui.run('checks', {}, ''),
					ui.busy || !!checkBlocked || !L.hasViewPermission(), 'Проверяем…')
			]),
			...checkedServices(checkBlocked || ['off', 'not_ready'].includes(ui.serviceCheckState) ? null : ui.services),
			...ui.errors('checks')
		])] : []),
		state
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
			'Его используют правила, где выбран «Сервер по умолчанию».' :
			'Для Авто нужны два подходящих сервера в одной группе подписки.')
	];
	if (shared.mode === 'auto' || fallbacks.length)
		rows.push(E('div', { class: 'dx-row' }, [switchMode]));
	return section(defaultServerLabel, rows);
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
	if (data.xray) {
		rows.push(switchRow('Заменять целевой адрес соединения', data.xray.override_destination,
			ui.setXrayDestination, disabled, 'dx-xray-destination', ui.pending('xray_settings')));
		rows.push(E('p', { class: 'dx-note' },
			'Помогает приложениям, которые подключаются по IP, например Claude на ПК, работать через личный прокси. Настройка действует на все маршруты Xray.'));
		rows.push(...ui.errors('xray_settings'));
	}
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

function sites(data, shared, ui) {
	const shunt = data.shunt;
	const summary = shunt ? row('Остальные сайты', routeLabel(shunt.fallback)) :
		row('Маршрут для сайтов', modeLabel(data));
	const sections = [section('Маршрутизация', [
		summary, linkRow('Настроить правила в PassWall2', passwall + '/settings')
	])];
	if (shunt && data.management && shared) {
		sections.push(section(sitesAndServicesLabel, presetRows(data, ui, false)));
		if (data.management.presets.some(preset => preset.strict && preset.enabled)) {
			const labels = { routes: 'Маршруты', fake: 'FakeDNS', firewall: 'Правила firewall4', dns: 'Списки DNS' };
			const checks = Object.entries(labels).map(([key, label]) =>
				row(label, ui.protection ? ui.protection[key] ? 'На месте' : 'Проверь настройки' : '—'));
			sections.push(section('Защита от прямого доступа', [...checks, ...ui.errors('leak_check')],
				ui.action('leak_check', 'Проверить защиту', () => ui.run('leak_check', {}, ''),
					ui.busy || !L.hasViewPermission(), 'Проверяем…')));
		}
		sections.push(geoCheck(data, ui), ...listsSection(data, ui));
	}
	return sections;
}

function fetchOverview() {
	return overview().then(data => typeof data?.configured === 'boolean' ? data : null, () => null);
}

function wizardSharedChoice(data) {
	const shared = data.shunt?.shared;
	const node = data.nodes.find(node => node.id === shared?.target);
	if (node && (shared.mode === 'manual' ||
		(shared.mode === 'auto' && shared.auto_fallbacks.includes(node.id))))
		return { mode: shared.mode, target: node.id };
	return { mode: 'manual', target: data.nodes[0]?.id ?? '' };
}

function wizardDefaultServer(data, ui) {
	const fallbacks = data.shunt?.shared?.auto_fallbacks ?? [];
	const choice = ui.configDraft?.defaultServer ?? wizardSharedChoice(data);
	const auto = '@auto';
	const options = [
		...(fallbacks.length ? [[auto, 'Авто']] : []),
		...data.nodes.map(node => [node.id, bridgeName(node)])
	];
	const fallback = data.shunt?.shared?.target;
	const [label, select] = control(defaultServerLabel, options, choice.mode === 'auto' ? auto : choice.target, target => {
		ui.editConfig(config => {
			config.defaultServer = target === auto ?
				{ mode: 'auto', target: fallbacks.includes(fallback) ? fallback : fallbacks[0] } :
				{ mode: 'manual', target };
		}, true);
		document.getElementById('dx-wizard-default-server')?.focus({ preventScroll: true });
	}, ui.busy || !options.length, 'dx-wizard-default-server', 'Выбрать сервер');
	select.setAttribute('aria-describedby', 'dx-wizard-default-server-help');
	return E('section', { class: 'dx-card' }, [
		E('p', { class: 'dx-row dx-help dx-wizard-intro', id: 'dx-wizard-default-server-help' },
			'Через этот сервер подключаются сайты и сервисы с настройкой «Сервер по умолчанию».' +
			(choice.mode === 'auto' ? ' В режиме «Авто» VPN выбирает доступный сервер с наименьшей задержкой.' : '')),
		E('div', { class: 'dx-row' }, [label, select])
	]);
}

const wizardStorageKey = 'doxfie.setup.draft';

function wizardZone(clock, selected) {
	if (!clock?.zones?.length)
		return '';
	const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	return selected ?? [browserZone, browserZone?.replace(/_/g, ' ')].find(zone => clock.zones.includes(zone)) ?? '';
}

function wizardClock(clock, ui) {
	if (!clock)
		return null;
	const rows = [E('p', { class: 'dx-row dx-help dx-wizard-intro', id: 'dx-wizard-zone-help' },
		'При обновлении подписки и геобаз VPN может перезапуститься на несколько секунд. Поэтому автообновления по умолчанию запланированы на раннее утро по местному времени.')];
	if (clock.zones.length) {
		const options = [['', 'Выбрать часовой пояс'], ...clock.zones.map(zone => [zone, zone])];
		const [label, field] = control('Часовой пояс', options, wizardZone(clock, ui.configDraft?.zone), zone => {
			ui.editConfig(config => { config.zone = zone; }, true);
			document.getElementById('dx-wizard-zone')?.focus({ preventScroll: true });
		}, ui.busy, 'dx-wizard-zone');
		field.setAttribute('aria-describedby', 'dx-wizard-zone-help');
		rows.push(E('div', { class: 'dx-row dx-wizard-zone-row' }, [label, field]));
	}
	return section('Часовой пояс роутера', rows);
}

function wizardRevision(data) {
	return JSON.stringify([
		data.shunt?.id, data.shunt?.shared?.revision, data.management.lists_revision,
		data.nodes.map(node => node.id), (data.proxies ?? []).map(proxy => proxy.id),
		data.management.presets.map(({ id, raw, linked, strict, owned, name, default: enabled, strict_default }) =>
			[id, raw, linked, strict, owned, name, enabled, strict_default])
	]);
}

function setupScreen(data, ui) {
	const step = ui.wizardStep();
	const reached = ui.wizardReach();
	const canEdit = L.hasViewPermission();
	const heading = E('h1', { class: 'dx-wizard-title' }, ['Настройка DoxfieVPN']);
	const progress = E('ol', { class: 'dx-steps', 'aria-label': 'Этапы настройки' },
		['Подписка', 'Что через VPN', 'Проверка'].map((label, index) => {
			const number = index + 1;
			const complete = number < reached;
			const current = step === number;
			const title = [complete && !current ? E('span', { class: 'dx-step-check', 'aria-hidden': 'true' }) : '',
				E('span', {}, label)];
			return E('li', { 'aria-current': current ? 'step' : null, class: complete ? 'dx-step-complete' : '' },
				canEdit && !current && number <= reached ?
					actionButton(title, () => ui.goToWizardStep(number), ui.busy, 'dx-step-link') :
					E('span', { class: 'dx-step-link' }, title));
		}));
	const header = E('div', { class: 'dx-wizard-header' }, [heading, progress]);
	if (!canEdit)
		return [header, section('Первая настройка', [row('Требуется доступ на изменение', '')])];
	if (step === 1)
		return [header, E('div', { class: 'dx-wizard-subscription' }, [
			wizardSubscription(ui, data.management.subscription.managed),
			...(data.support ? [
				E('div', { class: 'dx-wizard-divider', 'aria-hidden': 'true' }, 'или'),
				supportCard(data.support, ui)
			] : [])
		])];
	if (step === 2) {
		const finish = ui.action('rules', 'Применить и проверить', () => ui.applyConfiguration(true),
			ui.busy, 'Применяем…', 'dx-apply');
		return [header, wizardDefaultServer(data, ui), wizardClock(data.management.router_clock, ui),
			E('div', { class: 'dx-wizard-services' }, [
				section(sitesAndServicesLabel, [
					E('p', { class: 'dx-row dx-help dx-wizard-intro' }, 'Отметьте, что должно работать через VPN.'),
					...presetRows(data, ui, true)
				]),
				E('div', { class: 'dx-inline-actions dx-wizard-next' }, [
					actionButton('Назад', () => ui.goToWizardStep(1), ui.busy, 'dx-retry dx-wizard-back'), finish
				]),
				...ui.errors('rules')
			])];
	}
	const checking = ui.pending('wizard_checks');
	const off = !data.enabled || ui.serviceCheckState === 'off';
	const notReady = ui.serviceCheckState === 'not_ready' || (!data.running && !ui.serviceCheckState);
	const checked = !off && !notReady && !!ui.services;
	const status = checking ? 'Проверяем доступность сервисов с роутера…' :
		off ? 'VPN выключен. Включи его, чтобы проверить сервисы.' :
		notReady ? 'VPN включён в настройках, но не запустился. Его можно перезапустить и повторить проверку.' :
		checked ? 'Проверка завершена. Ниже результаты для каждого сервиса.' : 'Настройки применены. Запусти проверку доступности сервисов с роутера.';
	const previousTexts = ui.wizardCheckTexts ?? {};
	ui.wizardCheckTexts = {};
	const renderStatus = (id, value) => {
		const previous = previousTexts[id];
		ui.wizardCheckTexts[id] = value;
		return statusTransition(previous, value);
	};
	return [header, E('div', { class: 'dx-wizard-services' }, [
		section('Проверка сервисов с роутера', [
			E('div', { class: 'dx-row dx-check-intro' }, [
				E('span', { class: 'dx-help dx-check-summary', role: 'status' }, renderStatus('summary', status)),
				ui.action('wizard_checks', checking || !ui.services ? 'Проверить' : 'Проверить снова',
					() => ui.checkWizard(), ui.busy, 'Проверяем…')
			]),
			...checkedServices(checked && !checking ? ui.services : null, {
				placeholder: checking ? 'Ожидает результата' : 'Не проверен', renderStatus
			}),
			...ui.errors('wizard_checks', 'wizard_restart')
		]),
		E('div', { class: 'dx-inline-actions dx-wizard-next' }, [
			actionButton('Назад', () => ui.goToWizardStep(2), ui.busy, 'dx-retry dx-wizard-back'),
			...(off || notReady ? [ui.action('wizard_restart', off ? 'Включить VPN' : 'Перезапустить VPN',
				() => ui.restartWizardVpn(!data.enabled), ui.busy, 'Запускаем…')] : []),
			ui.action('wizard_finish', 'Завершить настройку',
				() => ui.run('wizard_finish', { profile: data.shunt?.id }, 'Первая настройка завершена'),
				ui.busy, 'Завершаем…', 'dx-apply')
		]),
		...ui.errors('wizard_finish')
	])];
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
		let sharedDraft;
		let applying = false;
		let applyMessage = '';
		let pendingAction;
		let toastTimer;
		const errors = new Map();
		const tabsContent = E('div');
		const updateCard = E('div', { class: 'dx-card dx-update-banner', role: 'region', 'aria-label': 'Обновление DoxfieVPN' });
		const updateSlot = E('div', { class: 'dx-update-slot', inert: '' }, [
			E('div', { class: 'dx-update-clip' }, updateCard)
		]);
		const panel = E('div', { class: 'dx-panel' }, [updateSlot, tabsContent]);
		let bannerVersion;
		let bannerRendered = false;
		const links = tabs.map(tab => E('a', { 'aria-label': tab.label, href: `#${tab.id}`, class: `dx-tab dx-tab-${tab.icon}` }, tab.label));
		const heading = E('h1', { class: 'dx-page-title' }, 'DoxfieVPN');
		const navigation = E('nav', { class: 'dx-nav', 'aria-label': 'DoxfieVPN' }, links);
		const toast = E('div', { class: 'dx-toast', role: 'status', 'aria-atomic': 'true' });
		const ui = { busy: false, subscriptionUrl: '', subscriptionEditing: false, proxyResults: new Map(), listDrafts: new Map(), listView: new Map(), listWarnings: new Map(),
			geoInput: '', draw: () => draw() };
		let wizardPage;
		ui.wizardReach = () => data.management.setup_checking && !ui.configDraft ? 3 :
			data.management.subscription.managed ? 2 : 1;
		ui.wizardStep = () => Math.min(wizardPage ?? ui.wizardReach(), ui.wizardReach());
		ui.goToWizardStep = step => {
			if (ui.busy || !data?.management?.setup || step > ui.wizardReach())
				return;
			wizardPage = step;
			draw();
			const current = panel.querySelector('.dx-steps [aria-current="step"]');
			current?.setAttribute('tabindex', '-1');
			current?.focus({ preventScroll: true });
			current?.scrollIntoView({ block: 'nearest' });
		};
		const storeWizard = () => {
			try {
				if (!data?.management?.setup)
					sessionStorage.removeItem(wizardStorageKey);
				else
					sessionStorage.setItem(wizardStorageKey, JSON.stringify({
						page: wizardPage, revision: ui.configDraft ? ui.wizardDraftRevision : wizardRevision(data),
						config: ui.configDraft ?? null
					}));
			} catch { /* The wizard also works when sessionStorage is unavailable. */ }
		};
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
		ui.errorMessage = key => errors.get(key);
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
		const hasDrafts = () => !!(sharedDraft || ui.configDraft);
		const validSharedSelection = () => {
			if (!sharedDraft)
				return true;
			const shared = currentShared();
			return shared?.mode === 'auto' ? shared.auto_fallbacks.includes(shared.target) :
				data?.nodes.some(node => node.id === shared?.target);
		};
		const drawBar = () => {
			const valid = validSharedSelection();
			const error = applyMessage || errors.get('rules');
			const saving = applying || ui.pending('rules');
			bar.hidden = !!data?.management?.setup || (!hasDrafts() && !saving && !error);
			applyNote.textContent = error ||
				(valid ? 'Есть несохраненные изменения' : 'Выбери страну на вкладке «Серверы»');
			applyButton.textContent = saving ? 'Применяем…' : 'Применить';
			applyButton.hidden = !hasDrafts() && !saving;
			discardButton.hidden = !hasDrafts();
			dismissApply.hidden = !error;
			applyButton.disabled = saving || ui.busy || !valid;
			discardButton.disabled = saving || ui.busy;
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
					link.url = url;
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
		let closingPicker;
		let pickerDeadline = 0;
		let pickerFrame = null;
		panel.addEventListener('change', event => {
			if (!event.target.matches('.dx-route-select'))
				return;
			const picker = getComputedStyle(event.target, '::picker(select)');
			if (picker.overlay === 'auto') {
				closingPicker = event.target;
				pickerDeadline = picker.transitionProperty.includes('overlay') ? performance.now() + 250 : 0;
			}
		}, true);
		const draw = () => {
			if (data?.management)
				storeWizard();
			// A selection changes the draft immediately. Leave its picker mounted for the fade-out.
			if (closingPicker?.isConnected && performance.now() < pickerDeadline &&
				getComputedStyle(closingPicker, '::picker(select)').overlay === 'auto') {
				pickerFrame ??= requestAnimationFrame(() => {
					pickerFrame = null;
					if (panel.isConnected)
						draw();
				});
				return;
			}
			if (pickerFrame != null) {
				cancelAnimationFrame(pickerFrame);
				pickerFrame = null;
			}
			const focusedPicker = closingPicker?.contains(document.activeElement) ? closingPicker.id : null;
			closingPicker = null;
			const focusedAction = panel.contains(document.activeElement) ? document.activeElement?.dataset.dxAction : null;
			const focusedOverride = document.activeElement?.id === 'dx-xray-destination';
			const visibleTabs = data?.management ? tabs : tabs.slice(0, 3);
			const id = visibleTabs.find(tab => tab.id === window.location.hash.slice(1))?.id ?? 'home';
			navigation.hidden = !!data?.management?.setup;
			heading.hidden = navigation.hidden;
			links.forEach((link, i) => { link.hidden = i >= visibleTabs.length; });
			const animate = activeTab != null && activeTab !== id;
			activeTab = id;
			syncSubscriptionLink(id === 'home' && data?.configured && !navigation.hidden &&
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
			} else if (data.management?.setup) {
				content = setupScreen(data, ui);
			} else if (id === 'servers') {
				content = servers(data, pingButton, results, checking, currentShared(), applying || ui.busy, onSharedChange, ui);
			} else if (id === 'sites') {
				content = sites(data, currentShared(), ui);
			} else if (id === 'dns') {
				content = dnsTab(data, ui);
			} else if (id === 'devices') {
				content = devicesTab(data, ui);
			} else if (id === 'service') {
				content = serviceTab(data, ui);
			} else {
				content = home(data, ui);
			}
			const management = data?.management;
			const update = data?.configured && !navigation.hidden ? management?.update : null;
			updateSlot.hidden = id === 'service' || navigation.hidden;
			if (update) {
				dom.content(updateCard, panelUpdate(management, ui, applying || ui.busy || !L.hasViewPermission()));
				updateSlot.inert = false;
				if (!bannerVersion) {
					const reveal = !bannerRendered &&
						(initial?.management?.update == null) && !updateSlot.hidden;
					if (reveal) {
						updateSlot.classList.add('dx-update-motion');
						updateSlot.getBoundingClientRect();
					} else {
						updateSlot.classList.remove('dx-update-motion');
					}
					updateSlot.classList.add('dx-update-open');
					bannerRendered = true;
				}
			} else if (bannerVersion) {
				updateSlot.inert = true;
				updateSlot.classList.add('dx-update-motion');
				updateSlot.classList.remove('dx-update-open');
			}
			bannerVersion = update?.version;
			dom.content(tabsContent, [E('div', { class: animate ? 'dx-tab-content dx-tab-enter' : 'dx-tab-content' }, content)]);
			ui.animateVpnSwitch?.(ui.vpnSwitch);
			ui.animateVpnSwitch = null;
			if ((ui.focusProxyOverride || focusedOverride) && id === 'servers') {
				const input = panel.querySelector('#dx-xray-destination');
				if (ui.focusProxyOverride)
					input?.scrollIntoView({ block: 'center' });
				ui.focusProxyOverride = false;
				input?.focus({ preventScroll: true });
			}
			if (focusedAction)
				focusAction(focusedAction);
			else if (focusedPicker)
				document.getElementById(focusedPicker)?.focus({ preventScroll: true });
			drawBar();
			syncLogTimer();
		};
		discardButton.addEventListener('click', () => {
			sharedDraft = null;
			ui.configDraft = null;
			applyMessage = '';
			ui.setError('rules');
			draw();
		});
		applyButton.addEventListener('click', async () => {
			if (applying || ui.busy || !hasDrafts() || !validSharedSelection())
				return;
			if (ui.configDraft && !sharedDraft) {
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

			const { id, shared } = data.shunt;
			applying = true;
			applyMessage = '';
			ui.setError('rules');
			draw();

			let state;
			try {
				({ state } = await applyRoutes(id, [], sharedDraft ?? {}, shared?.revision ?? '', ui.configDraft ?? {}));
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
				if ((!['failed', 'busy'].includes(state)) || updated.shunt?.id !== id ||
					updated.shunt.shared?.revision !== shared?.revision)
					sharedDraft = null;
				if (['applied', 'saved', 'saved_no_restart'].includes(state))
					ui.geoResult = null;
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
		const drawSupport = () => {
			const card = panel.querySelector('[data-dx-support-card]');
			if (!card) {
				draw();
				return;
			}
			const focusedAction = card.contains(document.activeElement) && document.activeElement.dataset.dxAction;
			const previous = card.querySelector('[data-dx-support-status]').dataset.dxSupportStatus;
			card.replaceWith(supportCard(data.support, ui, previous));
			if (focusedAction)
				focusAction(focusedAction);
		};
		ui.setSupport = async mode => {
			if (ui.supportBusy)
				return;
			if (mode === 'permanent' && !await confirmDialog({
				title: 'Открыть доступ постоянно?',
				text: 'Поддержка сможет заходить на роутер в любой момент, пока не выключите доступ.',
				confirm: 'Открыть доступ'
			}))
				return;
			ui.supportBusy = true;
			ui.setError('support');
			drawSupport();
			try {
				const result = await manage('support_mode', { mode, confirm: mode === 'permanent' });
				if (result.support)
					data.support = result.support;
				if (result.state !== 'done')
					throw new Error();
			} catch {
				ui.setError('support', 'Не удалось изменить доступ для поддержки');
			} finally {
				ui.supportBusy = false;
				drawSupport();
			}
		};
		ui.copySupportKey = async () => {
			try {
				const { key } = await manage('support_key', {});
				if (!key || !await copyText(key, panel))
					throw new Error();
				return true;
			} catch {
				ui.setError('support', 'Не удалось скопировать публичный ключ');
				draw();
				return false;
			}
		};
		const updateSupportReadout = () => {
			const support = data?.support;
			if (!support || document.hidden || !panel.isConnected)
				return;
			const seconds = supportSeconds(support);
			const status = supportStatus(support, seconds);
			const remaining = supportRemaining(seconds);
			const readout = panel.querySelector('[data-dx-support-status]');
			if (readout && readout.dataset.dxSupportStatus !== status) {
				dom.content(readout, statusTransition(readout.dataset.dxSupportStatus, status));
				readout.dataset.dxSupportStatus = status;
			}
			for (const [selector, text] of [
				['[data-dx-support-timer]', remaining],
				['[data-dx-support-home-status]', remaining || status]
			]) {
				const value = panel.querySelector(selector);
				if (value && value.textContent !== text)
					value.textContent = text;
			}
			panel.querySelector('[data-dx-support-dot]')?.classList.toggle('dx-good', support.state === 'open' && seconds !== 0);
			const homeRow = panel.querySelector('[data-dx-support-home]');
			if (homeRow)
				homeRow.hidden = support.mode === 'off';
			const homeState = panel.querySelector('[data-dx-home-state]');
			if (homeState)
				homeState.hidden = support.mode === 'off' && !needsProtectionCheck(data);
		};
		window.setInterval(() => {
			if (data?.support?.mode === 'temporary' && data.support.state === 'open')
				updateSupportReadout();
		}, 1000);
		let readingSupport = false;
		const showingWizardSupport = () => data?.management?.setup && ui.wizardStep() === 1;
		window.setInterval(async () => {
			if (!panel.isConnected || document.hidden || !data?.support || ui.supportBusy || readingSupport ||
				(activeTab !== 'service' && activeTab !== 'home' && !showingWizardSupport()))
				return;
			readingSupport = true;
			const before = data.support;
			try {
				const { support } = await overview(true);
				if (!support || ui.supportBusy || data?.support !== before)
					return;
				data.support = support;
				if ((activeTab === 'service' || showingWizardSupport()) && (support.mode !== before.mode || support.code !== before.code ||
					support.available !== before.available)) {
					drawSupport();
					return;
				}
				updateSupportReadout();
			} catch {
				// Keep the last displayed status while LuCI is reconnecting.
			} finally {
				readingSupport = false;
			}
		}, 2500);
		async function send(action, payload, start) {
			try {
				let reply = start ? await start() : await manage(action, payload);
				for (let attempt = 0; reply.state === 'running' && attempt < (action === 'zapret_install' ? 840 : 190); attempt++) {
					await new Promise(resolve => window.setTimeout(resolve, 1000));
					try {
						reply = await operation();
					} catch (error) {
						if (action === 'panel_update' || action === 'panel_rollback' || action === 'zapret_install') continue;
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
		ui.run = async (action, payload, success, { refresh = true, key = action, start } = {}) => {
			if (ui.busy || applying)
				return null;
			ui.busy = true;
			pendingAction = key;
			ui.setError(key);
			if (action === 'panel_check')
				ui.panelChecked = false;
			draw();
			let reply = await send(action, payload, start);
			if (reply.services)
				ui.services = reply.services;
			if (action === 'checks' && reply.state === 'done')
				ui.serviceCheckState = reply.vpn_state;
			if ((action === 'vpn' || action === 'restart') && reply.state === 'done') {
				ui.services = null;
				ui.serviceCheckState = null;
			}
			if (reply.dns)
				ui.dns = reply.dns;
			if (reply.geo)
				ui.geoResult = reply.geo;
			if (reply.state === 'done' && ['rules', 'vpn', 'subscription_refresh', 'restore', 'reset'].includes(action))
				ui.geoResult = null;
			if (reply.protection)
				ui.protection = reply.protection;
			let updated = refresh && await fetchOverview();
			if (key === 'vpn' && reply.state === 'done') {
				const matches = info => info && info.enabled === ui.vpnTarget && info.running === ui.vpnTarget;
				for (let attempt = 0; attempt < 4 && !matches(updated); attempt++) {
					await new Promise(resolve => window.setTimeout(resolve, 750));
					updated = await fetchOverview() ?? updated;
				}
				if (!matches(updated))
					reply = ui.vpnTarget && updated && !updated.running ? { state: 'vpn_not_running' } :
						{ state: 'unknown', message: 'Не удалось подтвердить состояние VPN.' };
			}
			if (updated)
				data = updated;
			if (key === 'vpn')
				ui.vpnStartFailed = ui.vpnTarget && !!updated && !updated.running && reply.state !== 'done';
			if (['subscription_save', 'subscription_refresh', 'restore', 'reset'].includes(action) &&
				['done', 'restart_failed'].includes(reply.state)) {
				ui.subscriptionLink = null;
				ui.setError('subscription_link');
			}
			if (action === 'subscription_save' && reply.state === 'done')
				wizardPage = undefined;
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
			} else if (!['list_overlap', 'list_restart_confirmation', 'proxy_override_choice', 'vpn_not_running'].includes(reply.state)) {
				const addingSubscription = action === 'subscription_preview' || action === 'subscription_save';
				const message = reply.state === 'subscription_failed' && addingSubscription ?
					'Не удалось добавить подписку. Попробуйте ещё раз. Если ошибка повторится, обратитесь в поддержку DoxfieVPN.' :
					operationMessages[reply.state] || operationMessages.unknown;
				ui.setError(key, reply.message || message);
			}
			draw();
			return reply;
		};
		ui.addEntryToList = (key, value) => {
			const source = data.management.lists.find(item => item.id === key);
			const draft = ui.listDrafts.get(key) ?? {
				...(source ?? { id: '', name: '', strict: false, target: data.shunt?.shared?.ready ? sharedRoute : '' }),
				entries: [...(source?.entries ?? [])], revision: data.management.lists_revision
			};
			if (value && !draft.entries.includes(value)) {
				if (draft.entries.length >= 500) {
					ui.setError('list:' + key, 'В списке уже 500 записей.');
				} else {
					draft.entries.push(value);
				}
			}
			ui.listDrafts.set(key, draft);
			ui.listQuery = '';
			ui.listView.set(key, { input: '', ...ui.listView.get(key), search: '', open: true });
			draw();
			if (key === 'new')
				document.getElementById('dx-list-name-new')?.focus({ preventScroll: true });
			document.getElementById('dx-list-target-' + key)?.scrollIntoView({ block: 'center' });
		};
		ui.saveList = async (list, key, draftId) => {
			const payload = { ...list, profile: data.shunt.id };
			const success = list.remove ? 'Список удален' : 'Список сохранен';
			let reply = await ui.run('list_save', payload, success, { key });
			if (reply?.state === 'list_overlap') {
				const examples = reply.warnings.slice(0, 4).map(warning =>
					warning.value.replace(/^domain:/, '') + ' уже входит в правило «' + warning.name + '»');
				if (!await confirmDialog({
					title: 'Некоторые записи уже используются',
					text: examples.join('. ') + '. При совпадении сработает первое правило.',
					confirm: 'Сохранить список'
				}))
					return;
				payload.accept_overlap = true;
				reply = await ui.run('list_save', payload, success, { key });
			}
			if (reply?.state === 'list_restart_confirmation') {
				if (!await confirmDialog({
					title: list.remove ? 'Удалить список?' : 'Сохранить список?',
					text: 'VPN перезапустится, соединения прервутся на несколько секунд.',
					confirm: list.remove ? 'Удалить' : 'Сохранить',
					danger: list.remove
				}))
					return;
				reply = await ui.run('list_save', { ...payload, accept_restart: true }, success, { key });
			}
			if (reply?.state === 'done') {
				ui.listDrafts.delete(draftId);
				ui.listView.delete(draftId);
				ui.listWarnings.delete(draftId);
				if (reply.warnings?.length || reply.warnings_partial) {
					ui.listQuery = '';
					ui.listView.set(reply.id, { input: '', search: '', open: true });
					ui.listWarnings.set(reply.id, { items: reply.warnings ?? [], partial: reply.warnings_partial });
				}
				ui.geoResult = null;
				draw();
			}
		};
		ui.saveProxy = async payload => {
			const offerOverride = data.xray?.override_destination === false;
			if (payload.id && data.enabled && !offerOverride && !await confirmDialog({
				title: 'Сохранить изменения прокси?',
				text: 'При изменении настроек PassWall2 перезапустится. Соединения прервутся на несколько секунд.',
				confirm: 'Сохранить'
			}))
				return;
			const editor = ui.proxyEdit;
			const options = { key: 'proxy_save:' + payload.id };
			const askOverride = restart => confirmDialog({
				title: 'Включить замену адреса?',
				text: 'Без неё приложения, которые подключаются по IP, могут не работать через прокси. ' +
					(restart ? 'При применении PassWall2 перезапустится.' : ''),
				confirm: 'Включить', cancel: 'Не сейчас'
			});
			let reply = await ui.run('proxy_save', { ...payload, offer_override: offerOverride }, 'Прокси сохранен', options);
			const staged = reply?.state === 'proxy_override_choice';
			if (staged) {
				const enabled = await askOverride(true);
				reply = await ui.run('proxy_save', { ...payload, override_destination: enabled }, 'Прокси сохранен', options);
			}
			if (reply?.state === 'done' || reply?.state === 'restart_failed') {
				ui.proxyEdit = null;
				ui.proxyResults.delete(payload.id);
				draw();
				if (!staged && reply.state === 'done' && data.xray?.override_destination === false &&
					await askOverride(data.enabled))
					await ui.run('xray_settings', { enabled: true, expected: false }, 'Настройка Xray сохранена');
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
		ui.startSubscriptionEdit = url => {
			ui.subscriptionUrl = url;
			ui.subscriptionEditing = true;
			ui.setError('subscription_save');
			draw();
			panel.querySelector('#dx-sub-edit-input')?.focus({ preventScroll: true });
		};
		ui.cancelSubscriptionEdit = () => {
			ui.subscriptionEditing = false;
			ui.subscriptionUrl = '';
			ui.setError('subscription_save');
			draw();
			focusAction('subscription_edit');
		};
		ui.connectSubscription = async () => {
			const url = ui.subscriptionUrl.trim();
			if (!url)
				return;
			const reply = await ui.run('subscription_save', {}, 'Подписка сохранена', {
				start: async () => {
					const preview = await send('subscription_preview', { url });
					return preview.state === 'preview' ?
						send('subscription_save', { receipt: preview.receipt }) : preview;
				}
			});
			if (['done', 'restart_failed'].includes(reply?.state)) {
				const wasEditing = ui.subscriptionEditing;
				ui.subscriptionEditing = false;
				ui.subscriptionUrl = '';
				draw();
				if (wasEditing)
					focusAction('subscription_edit');
			}
		};
		ui.saveSubscription = async () => {
			if (!await confirmDialog({
				title: 'Сохранить подписку?', text: 'Если список серверов изменится, VPN перезапустится.', confirm: 'Сохранить'
			}))
				return;
			await ui.connectSubscription();
		};
		ui.toggleVpn = async enabled => {
			if (ui.busy || applying)
				return;
			if (!enabled && !await confirmDialog({
				title: 'Выключить VPN?', text: 'Сервисы с защитой от прямого доступа могут стать недоступны.',
				confirm: 'Выключить', danger: true
			}))
				return;
			ui.vpnTarget = enabled;
			const action = enabled && data.enabled ? 'restart' : 'vpn';
			await ui.run(action, action === 'vpn' ? { enabled, expected: data.enabled } : {},
				enabled ? 'VPN включен' : 'VPN выключен', { key: 'vpn' });
		};
		ui.configuration = wizard => {
			const defaults = wizard && !data.management.setup_checking;
			return {
				profile: data.shunt?.id,
				revision: data.shunt?.shared?.revision,
				presets: data.management.presets.map(preset => {
					const enabled = preset.enabled || (defaults && preset.default && preset.owned);
					const strict = preset.enabled ? preset.strict :
						!!(defaults && preset.id === 'claude' && presetProtectionAvailable(preset));
					const target = preset.target || (wizard && enabled ? sharedRoute : '');
					return { id: preset.id, enabled, strict, target, expected: preset.raw,
						expected_linked: preset.linked, expected_strict: preset.strict };
				})
			};
		};
		ui.editConfig = (edit, wizard) => {
			if (wizard && !ui.configDraft)
				ui.wizardDraftRevision = wizardRevision(data);
			ui.configDraft ??= ui.configuration(wizard);
			edit(ui.configDraft);
			if (ui.invalidPresets?.size) {
				ui.invalidPresets = null;
				ui.setError('rules');
			}
			draw();
		};
		ui.validConfiguration = config => {
			const available = new Set(siteChoices(data, false).map(([id]) => id));
			const owned = new Set(data.management.presets.filter(preset => preset.owned).map(preset => preset.id));
			const missing = config.presets.filter(preset => preset.enabled && owned.has(preset.id) &&
				!available.has(preset.target) && preset.target !== sharedRoute && !(preset.strict ?
					preset.target === '_blackhole' : ['_direct', '_default'].includes(preset.target)));
			ui.invalidPresets = new Set(missing.map(preset => preset.id));
			if (missing.length) {
				const names = missing.map(({ id }) => data.management.presets.find(preset => preset.id === id)?.name);
				ui.setError('rules', 'Выбери сервер для следующих правил: ' + names.join(', ') + '.');
				draw();
				const first = panel.querySelector('.dx-preset-row [aria-invalid="true"]');
				first?.focus({ preventScroll: true });
				first?.scrollIntoView({ block: 'center' });
			}
			return !missing.length;
		};
		const applyWizard = async config => {
			const { defaultServer, zone: draftZone, ...prefs } = config;
			const clock = data.management.router_clock;
			const zone = wizardZone(clock, draftZone);
			if (zone)
				prefs.clock = { zone, expected: { zone: clock.zone, timezone: clock.timezone } };
			const apply = current => {
				const shared = current.shunt.shared;
				const needsShared = !shared.ready && config.presets.some(preset => preset.enabled && preset.target === sharedRoute);
				const choice = defaultServer ?? (needsShared ? wizardSharedChoice(current) : null);
				if (choice && !(choice.mode === 'auto' ? shared.auto_fallbacks.includes(choice.target) :
					current.nodes.some(node => node.id === choice.target)))
					return { state: 'invalid', message: 'Выбранный сервер по умолчанию недоступен. Выбери другой вариант.' };
				return applyRoutes(config.profile, [], choice ?? {}, shared.revision, { ...prefs, revision: shared.revision, wizard: true });
			};
			let reply = await apply(data);
			if (reply.state === 'busy' || reply.state === 'conflict') {
				if (reply.state === 'busy')
					await new Promise(resolve => window.setTimeout(resolve, 2500));
				const updated = await fetchOverview();
				// Rebase only the shared server revision. Keep per-rule expectations to protect concurrent edits.
				if (updated?.management?.setup && updated.management.subscription.managed &&
					updated.shunt?.id === config.profile && updated.shunt.shared)
					reply = await apply(updated);
			}
			const messages = {
				busy: 'VPN ещё применяет настройки. Подожди несколько секунд и нажми снова.',
				conflict: 'Настройки PassWall2 изменились или в LuCI есть несохранённые изменения. Проверь их и обнови страницу.',
				invalid: 'Не удалось применить выбранные маршруты. Проверь, что серверы есть в подписке.',
				shared_conflict: 'Сервер по умолчанию используется другими настройками PassWall2.'
			};
			return { ...reply, message: reply.message ?? messages[reply.state] };
		};
		ui.checkWizard = () => ui.run('checks', {}, '', { key: 'wizard_checks' });
		ui.restartWizardVpn = async enable => {
			const reply = await ui.run(enable ? 'vpn' : 'restart', enable ? { enabled: true, expected: false } : {}, '',
				{ key: 'wizard_restart' });
			if (reply?.state === 'done')
				await ui.checkWizard();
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
			const reply = await ui.run('rules', config, wizard ? '' : 'Правила сохранены',
				wizard ? { start: () => applyWizard(config) } : {});
			if (reply?.state === 'done') {
				ui.configDraft = null;
				if (wizard) {
					wizardPage = undefined;
					ui.services = null;
					ui.serviceCheckState = null;
					await ui.checkWizard();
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
			const open = activeTab === 'service' && !!data?.management && !data.management.setup;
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
			const selection = window.getSelection();
			if (!log || !selection)
				return ui.notify('Не удалось скопировать журнал');
			const range = document.createRange();
			range.selectNodeContents(log);
			selection.removeAllRanges();
			selection.addRange(range);
			try {
				if (document.execCommand('copy')) {
					selection.removeAllRanges();
					return ui.notify('Журнал скопирован');
				}
			} catch {}
			ui.notify(window.matchMedia('(pointer: coarse)').matches ?
				'Журнал выделен. Нажми и удерживай текст, затем выбери «Скопировать».' :
				'Журнал выделен. Нажми Ctrl+C.');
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
		if (data?.management?.setup) {
			try {
				const saved = JSON.parse(sessionStorage.getItem(wizardStorageKey));
				if (saved?.revision === wizardRevision(data)) {
					if (ui.wizardReach() >= 2)
						ui.configDraft = saved.config;
					ui.wizardDraftRevision = saved.revision;
					if ([1, 2, 3].includes(saved.page) && saved.page <= ui.wizardReach())
						wizardPage = saved.page;
				}
			} catch { /* A missing or unreadable draft falls back to the current configuration. */ }
		}
		draw();
		if (L.hasViewPermission() && data?.management?.check_due && !data.management.setup)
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
