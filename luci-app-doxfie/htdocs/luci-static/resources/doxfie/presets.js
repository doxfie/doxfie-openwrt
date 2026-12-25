'use strict';
'require baseclass';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';

const { buttonControl, compactSwitch, confirmDialog, confirmRestart, control, emptyList } = dxComponents;
const { sharedRoute, siteChoices, defaultTarget } = dxRouting;

function presetSwitch(label, checked, onChange, disabled, id, protectionFor) {
	const button = compactSwitch(protectionFor ? label + ' — ' + protectionFor : label,
		id, checked, disabled, onChange);
	const control = E('div', { class: 'dx-preset-toggle' + (protectionFor ? ' dx-preset-protection' : '') }, [
		button, E('label', { class: 'dx-label', for: id }, label)
	]);
	if (!protectionFor)
		return control;

	const helpId = id + '-help';
	const help = E('span', { id: helpId, role: 'tooltip', class: 'dx-preset-help' },
		'Если VPN недоступен, сервис не сможет подключиться напрямую');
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

function presetProtectionAvailable(preset) {
	return preset.protectable && preset.id === 'claude';
}

function presetLock(ui, preset, name, disabled) {
	const { id, locked } = preset;
	const label = locked ? 'Снять замок с сервера для ' + name : 'Закрепить сервер для ' + name;
	return buttonControl([], async () => {
		if (!ui.data.management.setup && (ui.configDraft || ui.listDrafts.size || ui.pendingEntries().length)) {
			ui.setError('rules', 'Сначала сохрани или отмени изменения');
			ui.draw();
			return;
		}
		if (locked && !await confirmDialog({
			title: 'Снять замок?',
			text: 'После этого можно будет сменить сервер для ' + name + ' или выключить Kill switch',
			confirm: 'Снять замок'
		}) || ui.busy)
			return;
		await ui.run('preset_lock', { id, locked: !locked, expected: preset.raw, profile: ui.data.shunt?.id },
			locked ? 'Замок снят' : 'Сервер закреплен', { key: 'rules' });
	}, disabled, 'dx-button dx-button-secondary dx-preset-lock dx-swap-icon' + (locked ? ' dx-preset-locked' : ''),
	{ id: 'dx-p-lock-' + id, title: label, 'aria-label': label });
}

function overrideNote(text, ui) {
	const link = E('a', { href: '#servers' }, 'Настройки подключения');
	link.addEventListener('click', () => { ui.focusProxyOverride = true; });
	return [E('p', { class: 'dx-row dx-proxy-override-warning' }, [
		text + ' ', link
	])];
}

function proxyOverrideWarning(data, target, ui) {
	return data.xray?.override_destination === false && data.proxies?.some(proxy => proxy.id === target)
		? overrideNote('Если приложение не работает через прокси, включи «Использовать домен вместо IP-адреса».', ui) : [];
}

function addressOverrideWarning(data, entries, ui) {
	return data.xray?.override_destination && entries.some(entry => !/^(domain|full|geosite):/.test(entry))
		? overrideNote('Записи с IP не действуют на большинство сайтов, пока включено «Использовать домен вместо IP-адреса».', ui) : [];
}

function presetIntro(wizard = false, shunt) {
	const hints = [];
	if (wizard)
		hints.push('Выбери сервер для каждого сервиса');
	if (wizard || shunt?.shared?.auto_available)
		hints.push('Автовыбор использует сервер с наименьшей задержкой');
	if (shunt?.fallback?.kind === 'direct')
		hints.push('Остальные сайты открываются без VPN');
	return hints.length ? E('div', { class: 'dx-row dx-help dx-check-intro' }, hints.join('. ')) : null;
}

function presetRows(data, ui, wizard) {
	const view = ui.configDraft ?? ui.configuration(wizard);
	const disabled = ui.busy || !L.hasViewPermission();
	const rows = [];
	for (const preset of view.presets) {
		const current = data.management.presets.find(entry => entry.id === preset.id);
		const id = preset.id;
		const presetDisabled = disabled || !current.owned || !!current.locked;
		const toggleId = 'dx-p-' + id;
		const name = id === 'github' ? 'GitHub и обновления' : current.name;
		const toggle = presetSwitch(name, preset.enabled, async enabled => {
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
					entry.target = defaultTarget(data);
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
						entry.target = defaultTarget(data);
				}, wizard);
			}, presetDisabled, protectionId, current.name));
		}
		if (preset.enabled) {
			const blocked = preset.target === '_blackhole';
			const values = siteChoices(data, !!data.shunt?.shared?.auto_available || preset.target === sharedRoute, preset.target);
			const selected = values.some(([value]) => value === preset.target) ? preset.target : '';
			const [serverLabel, select] = control('Сервер для ' + name, values, selected,
				target => ui.editConfig(config => { config.presets.find(row => row.id === id).target = target; }, wizard),
				presetDisabled, 'dx-p-target-' + id, 'Выбрать сервер');
			select.setAttribute('aria-label', serverLabel.textContent);
			if (blocked)
				select.title = current.locked ? 'Доступ закрыт. Сними замок и выбери сервер' : 'Доступ закрыт. Выбери сервер';
			select.classList.toggle('dx-preset-blocked', blocked);
			if (invalid)
				select.setAttribute('aria-invalid', 'true');
			controls.push(current.locked || (current.lockable && !wizard) ? E('div', { class: 'dx-preset-server' }, [
				select, presetLock(ui, current, name, disabled || !current.owned)
			]) : select);
		}
		rows.push(E('div', { class: 'dx-row dx-preset-row' + (protectedRow ? ' dx-preset-row-protected' : '') }, controls));
		if (preset.enabled && !wizard)
			rows.push(...proxyOverrideWarning(data, preset.target, ui));
	}
	return rows.length ? rows : [emptyList('Нет доступных сайтов и сервисов')];
}

function draftRevision(data) {
	return JSON.stringify([
		data.shunt?.id, data.shunt?.shared?.revision, data.management.lists_revision,
		data.nodes.map(node => node.id), (data.proxies ?? []).map(proxy => proxy.id),
		data.management.presets.map(({ id, raw, linked, strict, owned, name, default: enabled, strict_default }) =>
			[id, raw, linked, strict, owned, name, enabled, strict_default])
	]);
}

function bindPresets(ui) {
	ui.configuration = (wizard, data = ui.data) => {
		const defaults = wizard && !data.management.setup_checking;
		return {
			profile: data.shunt?.id,
			revision: data.shunt?.shared?.revision,
			presets: data.management.presets.map(preset => {
				const enabled = preset.enabled || (defaults && preset.default && preset.owned);
				const strict = preset.enabled ? preset.strict && preset.id !== 'openai' :
					!!(defaults && presetProtectionAvailable(preset));
				const target = preset.target || (wizard && enabled ? defaultTarget(data) : '');
				return { id: preset.id, enabled, strict, target, expected: preset.raw,
					expected_linked: preset.linked, expected_strict: preset.strict };
			})
		};
	};
	ui.editConfig = (edit, wizard) => {
		if (wizard && !ui.configDraft)
			ui.wizardDraftRevision = draftRevision(ui.data);
		if (!wizard && !ui.configDraft)
			ui.presetBaseline = ui.configuration(false);
		ui.configDraft ??= ui.configuration(wizard);
		edit(ui.configDraft);
		if (!wizard) {
			const baseline = ui.configuration(false);
			if (ui.configDraft.presets.every((item, i) => {
				const saved = baseline.presets[i];
				return item.id === saved?.id && item.enabled === saved.enabled &&
					(!item.enabled || (item.strict === saved.strict && item.target === saved.target));
			}))
				ui.configDraft = null;
			ui.setError('rules');
		}
		if (ui.invalidPresets?.size) {
			ui.invalidPresets = null;
			ui.setError('rules');
		}
		ui.draw();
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
			wizard ? { start: () => ui.applyWizard(config) } : {});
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
		return reply;
	};
	ui.validConfiguration = config => {
		const available = new Set(siteChoices(ui.data, false).map(([id]) => id));
		const owned = new Set(ui.data.management.presets.filter(preset => preset.owned).map(preset => preset.id));
		const missing = config.presets.filter(preset => preset.enabled && owned.has(preset.id) &&
			!available.has(preset.target) && preset.target !== sharedRoute && !(preset.strict ?
				preset.target === '_blackhole' : ['_direct', '_default'].includes(preset.target)));
		ui.invalidPresets = new Set(missing.map(preset => preset.id));
		if (missing.length) {
			const names = missing.map(({ id }) => ui.data.management.presets.find(preset => preset.id === id)?.name);
			ui.setError('rules', 'Выбери сервер для следующих правил: ' + names.join(', ') + '.');
			ui.draw();
			const first = ui.panel.querySelector('.dx-preset-row [aria-invalid="true"]');
			first?.focus({ preventScroll: true });
			first?.scrollIntoView({ block: 'center' });
		}
		return !missing.length;
	};
}

return baseclass.extend({ presetIntro, presetRows, proxyOverrideWarning, addressOverrideWarning, draftRevision, bindPresets });
