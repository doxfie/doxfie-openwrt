'use strict';
'require baseclass';
'require dom';
'require doxfie.components as dxComponents';
'require doxfie.api as dxApi';
'require doxfie.routing as dxRouting';

const { copyButton, actionButton, section, statusTransition, confirmDialog, copyText } = dxComponents;
const { manage, overview } = dxApi;
const { needsProtectionCheck } = dxRouting;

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
	return copyButton({
		action: 'support_copy', label: 'Копировать публичный ключ', success: 'Публичный ключ скопирован',
		feedbackMs: 1500, code, disabled, copy: ui.copySupportKey
	});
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
				'Отправь публичный ключ в поддержку для регистрации роутера')
		] : []),
		...ui.errors('support')
	]);
	card.dataset.dxSupportCard = '';
	return card;
}

function bindSupport(ui) {
	const drawSupport = () => {
		const card = ui.panel.querySelector('[data-dx-support-card]');
		if (!card) {
			ui.draw();
			return;
		}
		const focusedAction = card.contains(document.activeElement) && document.activeElement.dataset.dxAction;
		const previous = card.querySelector('[data-dx-support-status]').dataset.dxSupportStatus;
		card.replaceWith(supportCard(ui.data.support, ui, previous));
		if (focusedAction)
			ui.focusAction(focusedAction);
	};
	ui.setSupport = async mode => {
		if (ui.supportBusy)
			return;
		if (mode === 'permanent' && !await confirmDialog({
			title: 'Открыть доступ постоянно?',
			text: 'Поддержка сможет заходить на роутер в любой момент, пока не выключите доступ',
			confirm: 'Открыть доступ'
		}))
			return;
		ui.supportBusy = true;
		ui.setError('support');
		drawSupport();
		try {
			const result = await manage('support_mode', { mode, confirm: mode === 'permanent' });
			if (result.support)
				ui.data.support = result.support;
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
			if (!key || !await copyText(key, ui.panel))
				throw new Error();
			return true;
		} catch {
			ui.setError('support', 'Не удалось скопировать публичный ключ');
			ui.draw();
			return false;
		}
	};
	const updateSupportReadout = () => {
		const support = ui.data?.support;
		if (!support || document.hidden || !ui.panel.isConnected)
			return;
		const seconds = supportSeconds(support);
		const status = supportStatus(support, seconds);
		const remaining = supportRemaining(seconds);
		const readout = ui.panel.querySelector('[data-dx-support-status]');
		if (readout && readout.dataset.dxSupportStatus !== status) {
			dom.content(readout, statusTransition(readout.dataset.dxSupportStatus, status));
			readout.dataset.dxSupportStatus = status;
		}
		for (const [selector, text] of [
			['[data-dx-support-timer]', remaining],
			['[data-dx-support-home-status]', remaining || status]
		]) {
			const value = ui.panel.querySelector(selector);
			if (value && value.textContent !== text)
				value.textContent = text;
		}
		ui.panel.querySelector('[data-dx-support-dot]')?.classList.toggle('dx-good', support.state === 'open' && seconds !== 0);
		const homeRow = ui.panel.querySelector('[data-dx-support-home]');
		if (homeRow)
			homeRow.hidden = support.mode === 'off';
		const homeState = ui.panel.querySelector('[data-dx-home-state]');
		if (homeState)
			homeState.hidden = support.mode === 'off' && !needsProtectionCheck(ui.data);
	};
	window.setInterval(() => {
		if (ui.data?.support?.mode === 'temporary' && ui.data.support.state === 'open')
			updateSupportReadout();
	}, 1000);
	let readingSupport = false;
	const showingWizardSupport = () => ui.data?.management?.setup && ui.wizardStep() === 1;
	window.setInterval(async () => {
		if (!ui.panel.isConnected || document.hidden || !ui.data?.support || ui.supportBusy || readingSupport ||
			(ui.activeTab !== 'service' && ui.activeTab !== 'home' && !showingWizardSupport()))
			return;
		readingSupport = true;
		const before = ui.data.support;
		try {
			const { support } = await overview(true);
			if (!support || ui.supportBusy || ui.data?.support !== before)
				return;
			ui.data.support = support;
			if ((ui.activeTab === 'service' || showingWizardSupport()) && (support.mode !== before.mode || support.code !== before.code ||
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
}

return baseclass.extend({ supportRemaining, supportSeconds, supportStatus, supportCard, bindSupport });
