'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.support as dxSupport';
'require doxfie.subscription as dxSubscription';

const {
	switchButton, statusTransition, switchMotion, actionRow, checkDescription, section, row, dot, linkRow, checkedServices,
	confirmDialog, connectionWarning, actionButton
} = dxComponents;
const { needsProtectionCheck, passwall } = dxRouting;
const { supportRemaining, supportSeconds, supportStatus } = dxSupport;
const { openSubscription } = dxSubscription;

function vpnSwitch(onChange) {
	const button = switchButton('VPN', { 'data-dx-action': 'vpn_toggle' });
	button.addEventListener('click', () => {
		if (button.getAttribute('aria-disabled') !== 'true')
			onChange(button.getAttribute('aria-checked') !== 'true');
	});
	return button;
}

function restartButton(ui, restarting) {
	const label = 'Перезапустить VPN';
	const button = actionButton([], () => ui.toggleVpn(true, { restart: true }),
		!L.hasViewPermission() || (ui.busy && !restarting), { className: 'dx-vpn-restart' });
	button.dataset.dxAction = 'vpn_restart';
	button.title = label;
	button.setAttribute('aria-label', label);
	button.setAttribute('aria-busy', String(restarting));
	button.setAttribute('aria-disabled', String(button.disabled || restarting));
	return button;
}

function home(data, ui) {
	const pending = ui.pending('vpn');
	const restarting = pending && !!ui.vpnRestarting;
	const failed = !data.running && (data.enabled || ui.vpnStartFailed);
	const [status, color] = restarting ? ['Перезапускаем VPN…', 'neutral'] :
		pending ? [ui.vpnTarget ? 'Запускаем VPN…' : 'Выключаем VPN…', 'neutral'] :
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
		(data.running ? '' : 'VPN не запустился. Включи его тумблером, чтобы проверить сервисы') :
		'VPN выключен. Включи его, чтобы проверить сервисы';
	const support = data.support;
	const protectionWarning = needsProtectionCheck(data);
	const state = section('Состояние', [
		...(support ? [linkRow('Доступ для поддержки', '#service',
			E('span', { class: 'dx-value dx-support-timer', 'data-dx-support-home-status': '' },
				supportRemaining(supportSeconds(support)) || supportStatus(support)),
			{ 'data-dx-support-home': '', hidden: support.mode === 'off' ? '' : null })] : []),
		...(protectionWarning ? [row('Защита от прямого доступа', 'Требует проверки', dot('bad'))] : [])
	]);
	state.dataset.dxHomeState = '';
	state.hidden = !protectionWarning && (!support || support.mode === 'off');
	return [
		E('section', { class: 'dx-card dx-hero' }, [
			E('div', { class: 'dx-hero-status' }, [
				dot(color), E('h1', {}, [E('span', { role: 'status' }, title)]),
				...(data.management && data.enabled && data.running && (!pending || restarting) ?
					[restartButton(ui, restarting)] : []),
				...(data.management ? [ui.vpnSwitch] : [])
			]),
			...(failed && !pending && data.management && L.hasViewPermission() ? [
				E('div', { class: 'dx-row dx-help' }, 'Включи VPN тумблером, чтобы попробовать снова')
			] : []),
			...ui.errors('vpn')
		]),
		data.management ? openSubscription(data, ui) : section('Подписка', [
			row('Ссылка', data.has_subscription ? '••••••••••••' : 'Не настроена'),
			linkRow(data.has_subscription ? 'Изменить подписку в PassWall2' : 'Добавить подписку в PassWall2',
				`${passwall}/node_subscribe`)
		]),
		...(data.management ? [section('Проверка сервисов с роутера', [
			actionRow(checkBlocked || checkDescription('Время до начала ответа по HTTPS',
				'Время от начала HTTPS-запроса до первого байта ответа сервиса'),
				ui.action('checks', 'Проверить', () => ui.run('checks', {}, ''),
					ui.busy || !!checkBlocked || !L.hasViewPermission(), 'Проверяем…')),
			...checkedServices(data.management.service_checks, ui, {
				checking: ui.pending('checks'),
				blocked: !!checkBlocked || ['off', 'not_ready'].includes(ui.serviceCheckState)
			}),
			...ui.errors('checks')
		])] : []),
		state
	];
}

function bindHome(ui) {
	ui.toggleVpn = async (enabled, { restart = false } = {}) => {
		if (ui.busy)
			return;
		if (restart && !await confirmDialog({
			title: 'Перезапустить VPN?', text: connectionWarning, confirm: 'Перезапустить'
		}))
			return;
		if (!enabled && !await confirmDialog({
			title: 'Выключить VPN?', text: 'Сервисы с защитой от прямого доступа могут стать недоступны',
			confirm: 'Выключить', danger: true
		}))
			return;
		if (ui.busy || !L.hasViewPermission() || (restart && (!ui.data.enabled || !ui.data.running)))
			return;
		ui.vpnRestarting = restart;
		ui.vpnTarget = enabled;
		const action = enabled && ui.data.enabled ? 'restart' : 'vpn';
		await ui.run(action, action === 'vpn' ? { enabled, expected: ui.data.enabled } : {},
			restart ? 'VPN перезапущен' : enabled ? 'VPN включен' : 'VPN выключен', { key: 'vpn' });
	};
}

return baseclass.extend({ home, bindHome });
