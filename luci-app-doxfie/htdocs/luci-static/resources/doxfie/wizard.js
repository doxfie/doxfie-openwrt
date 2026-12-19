'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.subscription as dxSubscription';
'require doxfie.support as dxSupport';
'require doxfie.routing as dxRouting';
'require doxfie.presets as dxPresets';
'require doxfie.api as dxApi';

const { actionButton, section, row, statusTransition, checkedServices, control, confirmRestart } = dxComponents;
const { wizardSubscription } = dxSubscription;
const { supportCard } = dxSupport;
const {
	sitesAndServicesLabel, validServer, serverOptions, defaultServerLabel, fallbackTarget,
	sharedRoute
} = dxRouting;
const { presetRows, draftRevision } = dxPresets;
const { applyRoutes, fetchOverview } = dxApi;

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
					E('p', { class: 'dx-row dx-help dx-wizard-intro' }, 'Отметьте, что должно работать через VPN'),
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
		off ? 'VPN выключен. Включи его, чтобы проверить сервисы' :
		notReady ? 'VPN включён в настройках, но не запустился. Его можно перезапустить и повторить проверку' :
		checked ? 'Проверка завершена. Ниже результаты для каждого сервиса' : 'Настройки применены. Запусти проверку доступности сервисов с роутера';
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
			...checkedServices(data.management.service_checks, checked && !checking ? ui.services : null, {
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

function wizardSharedChoice(data) {
	const shared = data.shunt?.shared;
	if (validServer(shared, data.nodes))
		return { mode: shared.mode, target: shared.target };
	return { mode: 'manual', target: data.nodes[0]?.id ?? '' };
}

function wizardDefaultServer(data, ui) {
	const ids = new Set(data.nodes.map(node => node.id));
	const fallbacks = (data.shunt?.shared?.auto_fallbacks ?? []).filter(id => ids.has(id));
	const choice = ui.configDraft?.defaultServer ?? wizardSharedChoice(data);
	const auto = '@auto';
	const options = [
		...(fallbacks.length ? [[auto, 'Авто']] : []),
		...serverOptions(data.nodes)
	];
	const fallback = data.shunt?.shared?.target;
	const [label, select] = control(defaultServerLabel, options, choice.mode === 'auto' ? auto : choice.target, target => {
		ui.editConfig(config => {
			config.defaultServer = target === auto ?
				{ mode: 'auto', target: fallbackTarget(fallbacks, fallback) } :
				{ mode: 'manual', target };
		}, true);
		document.getElementById('dx-wizard-default-server')?.focus({ preventScroll: true });
	}, ui.busy || !options.length, 'dx-wizard-default-server', 'Выбрать сервер');
	select.setAttribute('aria-describedby', 'dx-wizard-default-server-help');
	return E('section', { class: 'dx-card' }, [
		E('p', { class: 'dx-row dx-help dx-wizard-intro', id: 'dx-wizard-default-server-help' },
			'Через этот сервер подключаются сайты и сервисы с настройкой «Сервер по умолчанию»' +
			(choice.mode === 'auto' ? '. В режиме «Авто» VPN выбирает доступный сервер с наименьшей задержкой' : '')),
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
		'При обновлении подписки и геобаз VPN может перезапуститься на несколько секунд. Поэтому автообновления по умолчанию запланированы на раннее утро по местному времени')];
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

function bindWizard(ui) {
	ui.wizardReach = () => ui.data.management.setup_checking && !ui.configDraft ? 3 :
		ui.data.management.subscription.managed ? 2 : 1;
	ui.wizardStep = () => Math.min(ui.wizardPage ?? ui.wizardReach(), ui.wizardReach());
	ui.goToWizardStep = step => {
		if (ui.busy || !ui.data?.management?.setup || step > ui.wizardReach())
			return;
		ui.wizardPage = step;
		ui.draw();
		const current = ui.panel.querySelector('.dx-steps [aria-current="step"]');
		current?.setAttribute('tabindex', '-1');
		current?.focus({ preventScroll: true });
		current?.scrollIntoView({ block: 'nearest' });
	};
	const storeWizard = () => {
		try {
			if (!ui.data?.management?.setup)
				sessionStorage.removeItem(wizardStorageKey);
			else
				sessionStorage.setItem(wizardStorageKey, JSON.stringify({
					page: ui.wizardPage, revision: ui.configDraft ? ui.wizardDraftRevision : draftRevision(ui.data),
					config: ui.configDraft ?? null
				}));
		} catch { /* The wizard also works when sessionStorage is unavailable. */ }
	};

	const applyWizard = async config => {
		const { defaultServer, zone: draftZone, ...prefs } = config;
		const clock = ui.data.management.router_clock;
		const zone = wizardZone(clock, draftZone);
		if (zone)
			prefs.clock = { zone, expected: { zone: clock.zone, timezone: clock.timezone } };
		const apply = current => {
			const shared = current.shunt.shared;
			const needsShared = !shared.ready && config.presets.some(preset => preset.enabled && preset.target === sharedRoute);
			const choice = defaultServer ?? (needsShared ? wizardSharedChoice(current) : null);
			if (choice && !validServer(choice, current.nodes, shared.auto_fallbacks))
				return { state: 'invalid', message: 'Выбранный сервер по умолчанию недоступен. Выбери другой вариант.' };
			return applyRoutes(config.profile, [], choice ?? {}, shared.revision, { ...prefs, revision: shared.revision, wizard: true });
		};
		let reply = await apply(ui.data);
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
		if (ui.busy || !ui.data.shunt?.shared)
			return;
		const config = ui.configDraft ?? ui.configuration(wizard);
		if (!ui.validConfiguration(config))
			return;
		if (!wizard && ui.data.enabled && !await confirmRestart('Сохранить правила?'))
			return;
		const reply = await ui.run('rules', config, wizard ? '' : 'Правила сохранены',
			wizard ? { start: () => applyWizard(config) } : {});
		if (reply?.state === 'done') {
			ui.configDraft = null;
			if (wizard) {
				ui.wizardPage = undefined;
				ui.services = null;
				ui.serviceCheckState = null;
				await ui.checkWizard();
			}
			ui.draw();
		}
	};

	if (ui.data?.management?.setup) {
		try {
			const saved = JSON.parse(sessionStorage.getItem(wizardStorageKey));
			if (saved?.revision === draftRevision(ui.data)) {
				if (ui.wizardReach() >= 2)
					ui.configDraft = saved.config;
				ui.wizardDraftRevision = saved.revision;
				if ([1, 2, 3].includes(saved.page) && saved.page <= ui.wizardReach())
					ui.wizardPage = saved.page;
			}
		} catch { /* A missing or unreadable draft falls back to the current configuration. */ }
	}

	return storeWizard;
}

return baseclass.extend({ setupScreen, bindWizard });
