'use strict';
'require view';
'require dom';
'require doxfie.api as dxApi';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';
'require doxfie.wizard as dxWizard';
'require doxfie.sites as dxSites';
'require doxfie.network as dxNetwork';
'require doxfie.service as dxService';
'require doxfie.home as dxHome';
'require doxfie.subscription as dxSubscription';
'require doxfie.presets as dxPresets';
'require doxfie.proxies as dxProxies';
'require doxfie.servers as dxServers';
'require doxfie.support as dxSupport';

const { fetchOverview, operationMessages, send } = dxApi;
const { actionButton, row, section } = dxComponents;
const { assets } = dxRouting;
const { setupScreen, bindWizard } = dxWizard;
const { sites, bindLists } = dxSites;
const { dnsTab, devicesTab } = dxNetwork;
const { serviceTab, offerPanelUpdate, bindService } = dxService;
const { home, bindHome } = dxHome;
const { subscriptionMotion, bindSubscription } = dxSubscription;
const { bindPresets } = dxPresets;
const { bindProxies } = dxProxies;
const { createServersPage } = dxServers;
const { bindSupport } = dxSupport;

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
		let activeTab;
		let pendingAction;
		let toastTimer;
		const errors = new Map();
		const tabsContent = E('div');
		const panel = E('div', { class: 'dx-panel' }, [tabsContent]);
		let stylesReady = false;
		const offerUpdate = () => {
			if (stylesReady && panel.isConnected && data?.configured && !navigation.hidden &&
				activeTab !== 'service' && !ui.busy && L.hasViewPermission())
				offerPanelUpdate(ui);
		};
		const links = tabs.map(tab => E('a', { 'aria-label': tab.label, href: `#${tab.id}`, class: `dx-tab dx-tab-${tab.icon}` }, tab.label));
		const heading = E('h1', { class: 'dx-page-title' }, 'DoxfieVPN');
		const navigation = E('nav', { class: 'dx-nav', 'aria-label': 'DoxfieVPN' }, links);
		const toast = E('div', { class: 'dx-toast', role: 'status', 'aria-atomic': 'true' });
		// LuCI caches modules. Keep drafts and listeners local to this view.
		const ui = {
			panel, busy: false,
			get data() { return data; },
			get activeTab() { return activeTab; },
			draw: () => draw()
		};
		const retry = E('button', { type: 'button', class: 'dx-retry' }, 'Повторить');
		const applyButton = E('button', { type: 'button', class: 'dx-apply' }, 'Применить');
		const discardButton = E('button', { type: 'button', class: 'dx-retry' }, 'Отменить');
		const applyNote = E('div', { class: 'dx-route-note', role: 'status' });
		const dismissApply = actionButton('Закрыть', () => {
			ui.setError('rules');
			drawBar();
		});
		const bar = E('div', { class: 'dx-card dx-route-actions', hidden: '' }, [
			applyNote, E('div', { class: 'dx-route-buttons' }, [dismissApply, discardButton, applyButton])
		]);
		ui.pending = key => pendingAction === key;
		ui.action = (key, title, callback, disabled, busyTitle, kind) => {
			const label = E('span', {}, title);
			const reserve = E('span', { class: 'dx-action-width', 'aria-hidden': 'true' }, busyTitle);
			const button = actionButton([label, reserve], event => {
				if (ui.pending(key) || button.getAttribute('aria-disabled') === 'true')
					event.preventDefault();
				else
					callback?.(event);
			}, false, kind);
			button.dataset.dxAction = key;
			// Long-running checks update in place to preserve keyboard focus and scroll.
			button.setPending = pending => {
				button.disabled = !!disabled && !pending;
				if (pending)
					button.setAttribute('aria-disabled', 'true');
				else
					button.removeAttribute('aria-disabled');
				const widthLabel = pending ? title : busyTitle;
				if (reserve.textContent !== widthLabel)
					reserve.textContent = widthLabel;
				const text = pending ? busyTitle : title;
				if (label.textContent !== text)
					label.textContent = text;
			};
			button.setPending(ui.pending(key));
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
			E('div', { class: 'dx-action-error', 'data-dx-error': key }, [
				E('span', { role: 'alert' }, errors.get(key)),
				actionButton('Закрыть', () => {
					ui.setError(key);
					draw();
					focusAction(key);
				})
			]));
		const hasDrafts = () => !!ui.configDraft;
		const drawBar = () => {
			const error = errors.get('rules');
			const saving = ui.pending('rules');
			bar.hidden = !!data?.management?.setup || (!hasDrafts() && !saving && !error);
			applyNote.textContent = error || 'Есть несохраненные изменения';
			applyButton.textContent = saving ? 'Применяем…' : 'Применить';
			applyButton.hidden = !hasDrafts() && !saving;
			discardButton.hidden = !hasDrafts();
			dismissApply.hidden = !error;
			applyButton.disabled = saving || ui.busy;
			discardButton.disabled = saving || ui.busy;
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
			const editorScroll = !animate && id === 'servers' && ui.proxyEdit ? window.scrollY : null;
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
				content = renderServers();
			} else if (id === 'sites') {
				content = sites(data, ui);
			} else if (id === 'dns') {
				content = dnsTab(data, ui);
			} else if (id === 'devices') {
				content = devicesTab(data, ui);
			} else if (id === 'service') {
				content = serviceTab(data, ui);
			} else {
				content = home(data, ui);
			}
			const animateLink = id === 'home' ? subscriptionMotion(tabsContent) : null;
			// Keep the entry animation running when a background request redraws this tab.
			if (animate || !tabsContent.firstElementChild)
				dom.content(tabsContent, [E('div', { class: animate ? 'dx-tab-content dx-tab-enter' : 'dx-tab-content' }, content)]);
			else
				dom.content(tabsContent.firstElementChild, content);
			animateLink?.();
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
			if (editorScroll !== null && window.scrollY !== editorScroll)
				window.scrollTo(0, editorScroll);
			syncLogTimer();
			offerUpdate();
		};
		discardButton.addEventListener('click', () => {
			ui.configDraft = null;
			ui.setError('rules');
			draw();
		});
		applyButton.addEventListener('click', () => {
			if (!ui.busy && hasDrafts())
				ui.applyConfiguration(false);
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
		ui.run = async (action, payload, success, { refresh = true, key = action, start } = {}) => {
			if (ui.busy)
				return null;
			ui.busy = true;
			pendingAction = key;
			ui.setError(key);
			if (action === 'panel_check')
				ui.panelChecked = false;
			if (action === 'checks') {
				ui.services = null;
				ui.serviceCheckState = null;
			}
			draw();
			const progress = action === 'checks' ? reply => {
				if (!reply.services)
					return;
				ui.services = reply.services;
				for (const [id, check] of Object.entries(reply.services))
					ui.serviceIndicators?.get(id)?.update(check, false);
			} : undefined;
			let reply = await send(action, payload, start, progress);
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
				ui.wizardPage = undefined;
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

		ui.focusAction = focusAction;
		bindHome(ui);
		bindPresets(ui);
		bindLists(ui);
		bindProxies(ui);
		const renderServers = createServersPage(ui);
		const syncSubscriptionLink = bindSubscription(ui);
		const syncLogTimer = bindService(ui);
		const storeWizard = bindWizard(ui);
		bindSupport(ui);

		window.addEventListener('hashchange', () => {
			if (window.location.hash !== '#servers')
				ui.proxyEdit = null;
			draw();
		});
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
			E('link', { rel: 'stylesheet', href: stylesheet, load: () => {
				stylesReady = true;
				offerUpdate();
			} }),
			E('div', { class: 'dx-shell' }, [
				heading, navigation, panel, bar, toast
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
