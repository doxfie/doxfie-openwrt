'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.support as dxSupport';
'require doxfie.subscription as dxSubscription';

const {
	switchButton, statusTransition, switchMotion, section, row, dot, linkRow, checkedServices,
	confirmDialog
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
		(data.running ? '' : 'VPN не запустился. Включи его тумблером, чтобы проверить сервисы') :
		'VPN выключен. Включи его, чтобы проверить сервисы';
	const checkTexts = ui.homeCheckTexts ??= new Map();
	const renderStatus = (id, value) => {
		const previous = checkTexts.get(id);
		checkTexts.set(id, value);
		return statusTransition(previous, value);
	};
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
			E('div', { class: 'dx-row dx-check-intro' }, [
				E('span', { class: 'dx-help dx-check-summary' }, checkBlocked ||
					'Проверяет доступность сервисов с роутера и показывает время ответа'),
				ui.action('checks', 'Проверить', () => ui.run('checks', {}, ''),
					ui.busy || !!checkBlocked || !L.hasViewPermission(), 'Проверяем…')
			]),
			...checkedServices(data.management.service_checks,
				checkBlocked || ['off', 'not_ready'].includes(ui.serviceCheckState) ? null : ui.services,
				{ placeholder: '', renderStatus }),
			...ui.errors('checks')
		])] : []),
		state
	];
}

function bindHome(ui) {
	ui.toggleVpn = async enabled => {
		if (ui.busy || ui.applying)
			return;
		if (!enabled && !await confirmDialog({
			title: 'Выключить VPN?', text: 'Сервисы с защитой от прямого доступа могут стать недоступны',
			confirm: 'Выключить', danger: true
		}))
			return;
		ui.vpnTarget = enabled;
		const action = enabled && ui.data.enabled ? 'restart' : 'vpn';
		await ui.run(action, action === 'vpn' ? { enabled, expected: ui.data.enabled } : {},
			enabled ? 'VPN включен' : 'VPN выключен', { key: 'vpn' });
	};
}

return baseclass.extend({ home, bindHome });
