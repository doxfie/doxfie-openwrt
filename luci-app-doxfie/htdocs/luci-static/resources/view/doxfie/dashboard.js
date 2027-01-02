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
'require doxfie.guard as dxGuard';
'require doxfie.capture as dxCapture';

const { fetchOverview, operationMessages, send } = dxApi;
const { actionButton, row, section } = dxComponents;
const { assets } = dxRouting;
const { setupScreen, bindWizard } = dxWizard;
const { sites, bindLists } = dxSites;
const { devicesTab, bindDevices } = dxNetwork;
const { serviceTab, offerPanelUpdate, continueComponents, bindService } = dxService;
const { home, bindHome } = dxHome;
const { subscriptionMotion, bindSubscription } = dxSubscription;
const { bindPresets } = dxPresets;
const { bindProxies } = dxProxies;
const { createServersPage } = dxServers;
const { bindSupport } = dxSupport;
const { bindGuard } = dxGuard;
const { bindCapture } = dxCapture;

const tabs = [
	{ id: 'home', label: 'Главная', icon: 'home' },
	{ id: 'servers', label: 'Серверы', icon: 'servers' },
	{ id: 'sites', label: 'Правила', icon: 'sites' },
	{ id: 'devices', label: 'Устройства', icon: 'devices' },
	{ id: 'service', label: 'Система', icon: 'service' }
];

// LuCI caches view modules. Share one stylesheet per document, including in-flight loads.
let styles;
let styleRetries = 0;
function loadStyles() {
	if (styles)
		return styles;
	const version = L.env?.resource_version;
	const href = new URL(assets + '/dashboard.css', document.baseURI);
	if (version)
		href.searchParams.set('v', version);
	// A timed-out request may still be in flight. Do not join it on retry.
	if (styleRetries)
		href.searchParams.set('retry', styleRetries);
	styles = new Promise(resolve => {
		const link = E('link', { rel: 'stylesheet', href: href.href });
		const finish = ready => {
			clearTimeout(timer);
			link.onload = link.onerror = null;
			if (!ready) {
				link.remove();
				styleRetries++;
				styles = null;
			}
			resolve(ready);
		};
		const timer = setTimeout(() => finish(false), 15000);
		link.onload = () => finish(true);
		link.onerror = () => finish(false);
		document.head.append(link);
	});
	return styles;
}

return view.extend({
	load() {
		return Promise.all([fetchOverview(), loadStyles()]);
	},

	render([initial, ready]) {
		if (!ready) {
			// Only the host theme is available when the dashboard stylesheet fails.
			const message = E('p', { role: 'alert' }, 'Не удалось загрузить стили DoxfieVPN');
			const retry = E('button', { type: 'button', class: 'cbi-button' }, 'Повторить');
			const error = E('div', { class: 'alert-message warning' }, [message, retry]);
			retry.addEventListener('click', async () => {
				if (retry.disabled)
					return;
				retry.disabled = true;
				retry.textContent = 'Загружаем…';
				const loaded = await loadStyles();
				if (!error.isConnected)
					return;
				if (loaded) {
					const root = this.render([initial, true]);
					error.replaceWith(root);
					const title = root.querySelector('h1:not([hidden])');
					if (title) {
						title.tabIndex = -1;
						title.focus();
					}
				} else {
					retry.textContent = 'Повторить';
					retry.disabled = false;
					retry.focus();
				}
			});
			return error;
		}

		let data = initial;
		let activeTab;
		let pendingAction;
		let pressedKey;
		let idleDisabled;
		let readVersion = 0;
		let conflictSnapshot;
		let toastTimer;
		const errors = new Map();
		const tabsContent = E('div');
		const panel = E('div', { class: 'dx-panel' }, [tabsContent]);
		const offerUpdate = () => {
			if (panel.isConnected && data?.configured && !navigation.hidden &&
				activeTab !== 'service' && !ui.busy && !ui.proxyEdit && !ui.subscriptionEditing &&
				!unsavedChanges() && L.hasViewPermission())
				offerPanelUpdate(ui);
		};
		const links = tabs.map(tab => E('a', { href: '#' + tab.id, class: 'dx-tab dx-tab-' + tab.icon },
			tab.label));
		const heading = E('h1', { class: 'dx-page-title' }, 'DoxfieVPN');
		const navigation = E('nav', { class: 'dx-nav', 'aria-label': 'DoxfieVPN' }, links);
		const toast = E('div', { class: 'dx-toast', role: 'status', 'aria-atomic': 'true' });
		// LuCI caches modules. Keep drafts and listeners local to this view.
		const ui = {
			panel, busy: false,
			get data() { return data; },
			get activeTab() { return activeTab; },
			draw: () => draw(),
			// Use it when an error or a result may appear or disappear.
			redraw: (change = draw) => dxComponents.redrawResults(panel, change)
		};
		const retry = actionButton('Повторить');
		ui.pending = key => pendingAction === key;
		ui.action = dxComponents.pendingButton.bind(null, ui);
		const applyButton = ui.action('rules', 'Сохранить', null, false, 'Сохраняем…', { variant: 'primary' });
		const discardButton = actionButton('Отмена');
		const applyNote = E('div', { class: 'dx-route-note', role: 'status' });
		const saveKey = () => activeTab === 'service' ? 'updates_save' : activeTab === 'devices' ? 'devices_save' : 'rules';
		const dismissApply = actionButton('Закрыть', () => {
			ui.setError(saveKey());
			drawBar();
			(applyButton.hidden ? links.find(link => link.hash === '#' + activeTab) : applyButton)?.focus();
		});
		const bar = E('div', { class: 'dx-card dx-route-actions', hidden: '' }, [
			applyNote, E('div', { class: 'dx-route-buttons' }, [dismissApply, discardButton, applyButton])
		]);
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
					ui.redraw();
					focusAction(key);
				})
			]));
		// Actions disable every control. Dim only the pressed one and those that were unavailable before.
		const controls = () => {
			const seen = new Map();
			return [...panel.querySelectorAll('button, input, select, textarea')].map(control => {
				const name = control.id || control.dataset.dxAction ||
					control.tagName + (control.getAttribute('aria-label') || control.textContent);
				const count = (seen.get(name) ?? 0) + 1;
				seen.set(name, count);
				return [control, name + ' ' + count];
			});
		};
		const holdControls = () => {
			for (const [control, key] of controls())
				control.classList.toggle('dx-held', control.disabled && key !== pressedKey && !idleDisabled.has(key));
		};
		const hasDrafts = () => !!ui.configDraft || ui.listDrafts.size > 0 || ui.pendingEntries().length > 0;
		const editorChanged = () => ui.proxyEdit?.dirty || (ui.subscriptionEditing && ui.subscriptionChanged());
		const unsavedChanges = () => hasDrafts() || ui.deviceDrafts.size > 0 || !!ui.updateDraft || editorChanged();
		const recovery = E('div', { class: 'dx-card dx-action-error dx-recovery', hidden: '' });
		// Suspend the original operation until a read succeeds. Never replay a write.
		const waitForOverview = message => new Promise(resolve => {
			const read = actionButton('Повторить чтение', async () => {
				if (read.disabled)
					return;
				read.disabled = true;
				const snapshot = await fetchOverview();
				read.disabled = false;
				if (!snapshot) {
					read.focus();
					return;
				}
				recovery.replaceChildren();
				recovery.hidden = true;
				panel.inert = navigation.inert = false;
				resolve(snapshot);
			});
			recovery.replaceChildren(E('span', { role: 'alert' }, message), read);
			panel.inert = navigation.inert = true;
			recovery.hidden = false;
			read.focus();
		});
		const drawBar = () => {
			const hint = panel.querySelector('.dx-geo-saved');
			if (hint)
				hint.hidden = !hasDrafts();
			const devices = activeTab === 'devices';
			const service = activeTab === 'service';
			const key = saveKey();
			const dirty = service ? !!ui.updateDraft : devices ? ui.deviceDrafts.size > 0 : hasDrafts();
			const error = errors.get(key) || (devices && ui.deviceConflict ? 'Проверь изменившиеся устройства перед сохранением' : '');
			const saving = ui.pending(key);
			bar.hidden = (!service && !devices && activeTab !== 'sites') || !!data?.management?.setup || (!dirty && !error);
			applyNote.textContent = error || 'Есть несохраненные изменения';
			applyNote.classList.toggle('dx-route-error', !!error);
			applyButton.setPending(saving);
			applyButton.hidden = !dirty && !saving;
			discardButton.hidden = !dirty;
			dismissApply.hidden = !errors.get(key);
			applyButton.disabled = (ui.busy && !saving) || (devices && ui.deviceConflict);
			discardButton.disabled = saving || ui.busy;
			applyButton.classList.toggle('dx-held', ui.busy && !(devices && ui.deviceConflict));
			discardButton.classList.toggle('dx-held', ui.busy);
		};
		ui.updateScheduleBar = () => {
			ui.setError('updates_save');
			drawBar();
		};
		ui.updateDeviceBar = () => {
			ui.setError('devices_save');
			drawBar();
		};
		ui.updateSitesBar = () => {
			ui.setError('rules');
			drawBar();
		};
		// Keep keyboard focus clear of the mobile navigation and the sticky save bar.
		const revealFocus = () => {
			const target = document.activeElement;
			if (!panel.contains(target) || !target.matches(':focus-visible'))
				return;
			const rect = target.getBoundingClientRect();
			const boundary = Math.min(innerHeight, bar.hidden ? Infinity : bar.getBoundingClientRect().top,
				getComputedStyle(navigation).position === 'fixed' && !navigation.hidden ?
					navigation.getBoundingClientRect().top : Infinity);
			if (rect.bottom > boundary || rect.top < 0)
				target.scrollIntoView({ block: 'center', behavior: 'instant' });
		};
		panel.addEventListener('focusin', () => requestAnimationFrame(revealFocus));
		const barSize = new ResizeObserver(() => {
			toast.style.setProperty('--actions-height', bar.hidden ? '0px' : bar.offsetHeight + 'px');
			revealFocus();
		});
		barSize.observe(bar);
		let closingPicker;
		let pickerDeadline = 0;
		let pickerFrame = null;
		panel.addEventListener('change', event => {
			if (!event.target.matches('.dx-route-select'))
				return;
			const picker = getComputedStyle(event.target, '::picker(select)');
			if (picker.overlay === 'auto') {
				closingPicker = event.target;
				const duration = parseFloat(getComputedStyle(panel).getPropertyValue('--duration-fast'));
				pickerDeadline = picker.transitionProperty.includes('overlay') ? performance.now() + duration + 100 : 0;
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
			if (!ui.busy)
				idleDisabled = pressedKey = null;
			else
				idleDisabled ??= new Set(controls().filter(([control]) => control.disabled).map(([, key]) => key));
			const focusedPicker = closingPicker?.contains(document.activeElement) ? closingPicker.id : null;
			closingPicker = null;
			const focusedId = panel.contains(document.activeElement) ? document.activeElement.id : '';
			const focusedAction = panel.contains(document.activeElement) ? document.activeElement?.dataset.dxAction : null;
			const focusedOverride = document.activeElement?.id === 'dx-xray-destination';
			const visibleTabs = data?.management ? tabs : tabs.slice(0, 3);
			if (window.location.hash === '#dns')
				window.history.replaceState(null, '', '#servers');
			const id = leaving || panel.inert ? activeTab : visibleTabs.find(tab => tab.id === window.location.hash.slice(1))?.id ?? 'home';
			navigation.hidden = !!data?.management?.setup;
			heading.hidden = navigation.hidden;
			links.forEach((link, i) => { link.hidden = i >= visibleTabs.length; });
			const animate = activeTab != null && activeTab !== id;
			// The tab is empty for a moment while it redraws, and the browser may scroll the shorter page up.
			const previousScroll = animate ? null : window.scrollY;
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
			if (ui.busy)
				holdControls();
			const focusOverride = (ui.focusProxyOverride || focusedOverride) && id === 'servers';
			if (focusOverride) {
				const input = panel.querySelector('#dx-xray-destination');
				if (ui.focusProxyOverride && input) {
					input.scrollIntoView({ block: 'center' });
					dxComponents.highlight(input.closest('.dx-card'));
				}
				ui.focusProxyOverride = false;
				input?.focus({ preventScroll: true });
			}
			if (!animate && !focusOverride) {
				if (focusedAction)
					focusAction(focusedAction);
				else if (focusedPicker || focusedId)
					document.getElementById(focusedPicker || focusedId)?.focus({ preventScroll: true });
			}
			drawBar();
			if (previousScroll !== null && window.scrollY !== previousScroll)
				window.scrollTo(0, previousScroll);
			syncLogTimer();
			offerUpdate();
		};
		discardButton.addEventListener('click', () => {
			if (activeTab === 'devices' || activeTab === 'service') {
				if (activeTab === 'devices')
					ui.deviceDrafts.clear();
				else
					ui.updateDraft = null;
				ui.setError(saveKey());
				draw();
				links.find(link => link.hash === '#' + activeTab)?.focus({ preventScroll: true });
				return;
			}
			ui.discardSites();
			if (conflictSnapshot) {
				data = conflictSnapshot;
				conflictSnapshot = null;
			}
			ui.setError('rules');
			draw();
			links.find(link => link.hash === '#sites')?.focus();
		});
		applyButton.addEventListener('click', () => {
			if (ui.busy)
				return;
			if (activeTab === 'service')
				ui.saveSchedule();
			else if (activeTab === 'devices')
				ui.saveDevices();
			else if (hasDrafts())
				ui.saveSites();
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
		ui.refreshDevices = async () => {
			if (ui.busy)
				return;
			readVersion++;
			ui.busy = true;
			pendingAction = 'devices_read';
			ui.setError(pendingAction);
			ui.redraw();
			const snapshot = await fetchOverview();
			if (snapshot?.management?.devices)
				data = snapshot;
			else
				ui.setError(pendingAction, 'Не удалось обновить список устройств. Попробуй еще раз');
			ui.busy = false;
			pendingAction = null;
			ui.redraw();
		};
		ui.run = async (action, payload, success, { refresh = true, key = action, start, settle } = {}) => {
			if (ui.busy)
				return null;
			const originId = document.activeElement?.id;
			const originTab = activeTab;
			pressedKey = controls().find(([control]) => control === document.activeElement)?.[1];
			ui.cancelGeo();
			readVersion++;
			ui.busy = true;
			pendingAction = key;
			ui.setError(key);
			if (action === 'checks') {
				ui.services = null;
				ui.serviceCheckState = null;
			}
			ui.redraw();
			const progress = action === 'dns_change' ? reply => {
				if (reply.phase)
					ui.dnsProgress?.(reply.phase);
			} : action === 'checks' ? reply => {
				if (!reply.services)
					return;
				ui.services = reply.services;
				for (const [id, check] of Object.entries(reply.services))
					ui.serviceIndicators?.get(id)?.update(check, false);
			} : undefined;
			if (ui.geoSearchTask)
				await ui.geoSearchTask;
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
			if (action === 'dns_change' && reply.state !== 'preview')
				ui.dns = null;
			if (reply.state === 'done' && ((['rules', 'sites_save'].includes(action) && ui.geoResult?.route) ||
				['vpn', 'subscription_refresh', 'restore', 'reset'].includes(action)))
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
						{ state: 'unknown', message: 'Не удалось подтвердить состояние VPN' };
			}
			if (refresh && !updated && ['done', 'restart_failed'].includes(reply.state) &&
				!['checks', 'panel_check', 'panel_update', 'panel_rollback', 'zapret_install', 'components_update'].includes(action)) {
				updated = await waitForOverview(reply.state === 'restart_failed' ?
					'Перезапуск не удался. Данные на экране устарели' :
					'Изменения приняты. Не удалось прочитать настройки, данные на экране могут быть устаревшими');
			}
			if (reply.state === 'conflict' && key === 'rules' && action !== 'preset_lock' && !data.management.setup) {
				const reviewed = updated && !document.querySelector('.dx-modal') && await ui.reviewSites(updated);
				reply.message = reviewed ? 'Черновик перенесен. Проверь изменения перед сохранением' :
					'Сохранение отменено. Черновик остался на странице. Повтори сохранение для сверки';
				if (!reviewed) {
					conflictSnapshot = updated;
					updated = null;
				}
			}
			if (updated) {
				conflictSnapshot = null;
				data = updated;
			}
			if (action === 'updates_save' && reply.state === 'done')
				ui.updateDraft = null;
			if (action === 'devices_save' && ['done', 'restart_failed'].includes(reply.state))
				ui.deviceDrafts.clear();
			if (key === 'vpn')
				ui.vpnStartFailed = ui.vpnTarget && !!updated && !updated.running && reply.state !== 'done';
			if (['subscription_save', 'subscription_refresh', 'restore', 'reset'].includes(action) &&
				['done', 'restart_failed'].includes(reply.state)) {
				ui.subscriptionLink = null;
				ui.setError('subscription_link');
			}
			if (action === 'subscription_save' && reply.state === 'done')
				ui.wizardPage = undefined;
			// The previous result stays visible during a new check, so the card does not jump twice.
			if (action === 'panel_check') {
				ui.panelChecked = reply.state === 'done' && !!updated?.management;
				if (reply.state === 'done' && !ui.panelChecked)
					reply = { state: 'unknown', message: 'Не удалось прочитать результат проверки обновлений' };
			}
			settle?.(reply);
			ui.busy = false;
			pendingAction = null;
			if (reply.state === 'done' || reply.state === 'preview') {
				if (success)
					ui.notify(success);
			} else if (!['list_overlap', 'list_restart_confirmation', 'proxy_override_choice', 'vpn_not_running'].includes(reply.state)) {
				const addingSubscription = action === 'subscription_preview' || action === 'subscription_save';
				const message = reply.state === 'subscription_failed' && addingSubscription ?
					'Не удалось добавить подписку. Попробуй еще раз. Если ошибка повторится, обратись в поддержку DoxfieVPN' :
					operationMessages[reply.state] || operationMessages.unknown;
				ui.setError(key, reply.message || message);
			}
			ui.redraw();
			if (originTab === activeTab && document.activeElement === document.body && !document.querySelector('.dx-modal')) {
				if (originId)
					document.getElementById(originId)?.focus({ preventScroll: true });
				if (document.activeElement === document.body && ['rules', 'devices_save', 'updates_save'].includes(key) && !data.management?.setup)
					(applyButton.hidden ? links.find(link => link.hash === '#' + activeTab) : applyButton)?.focus({ preventScroll: true });
			}
			return reply;
		};

		ui.focusAction = focusAction;
		bindHome(ui);
		bindPresets(ui);
		bindLists(ui);
		bindDevices(ui);
		bindProxies(ui);
		const renderServers = createServersPage(ui);
		const syncSubscriptionLink = bindSubscription(ui);
		const syncLogTimer = bindService(ui);
		const storeWizard = bindWizard(ui);
		bindSupport(ui);
		bindGuard(ui);
		bindCapture(ui);

		window.addEventListener('beforeunload', event => {
			if (panel.isConnected && !data?.management?.setup && unsavedChanges()) {
				event.preventDefault();
				event.returnValue = true;
			}
		});
		let leaving = false;
		window.addEventListener('hashchange', async () => {
			if (!panel.isConnected || leaving)
				return;
			if (panel.inert) {
				window.history.replaceState(null, '', '#' + activeTab);
				return;
			}
			const previous = activeTab;
			if (window.location.hash !== '#' + previous && !data?.management?.setup) {
				const proxy = previous === 'servers' && ui.proxyEdit;
				const subscription = previous === 'home' && ui.subscriptionEditing;
				if (editorChanged()) {
					leaving = true;
					const discard = !ui.busy && !document.querySelector('.dx-modal') && await dxComponents.confirmDialog({
						title: 'Закрыть без сохранения?', text: 'Введенные данные будут потеряны',
						confirm: 'Закрыть', cancel: 'Вернуться', danger: true
					});
					leaving = false;
					if (!discard) {
						window.history.replaceState(null, '', '#' + previous);
						return;
					}
				}
				if (proxy)
					ui.proxyEdit = null;
				if (subscription)
					ui.cancelSubscriptionEdit(false);
			}
			draw();
		});
		draw();
		if (L.hasViewPermission() && data?.management?.check_due && !data.management.setup) {
			const requestVersion = readVersion;
			send('panel_cached', {}).then(async reply => {
				if (reply.state === 'done' && requestVersion === readVersion) {
					const latest = await fetchOverview();
					if (!latest || requestVersion !== readVersion)
						return;
					data = latest;
					draw();
				}
			});
		}
		// The first draw happens before LuCI attaches the view.
		requestAnimationFrame(() => {
			if (panel.isConnected && data?.configured && L.hasViewPermission() && !data.management.setup)
				continueComponents(ui);
			offerUpdate();
		});
		return E('div', { class: 'dx' }, [
			E('div', { class: 'dx-shell' }, [
				heading, navigation, recovery, panel, bar, toast
			])
		]);
	},

	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
