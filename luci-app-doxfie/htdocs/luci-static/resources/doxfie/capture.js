'use strict';
'require baseclass';
'require doxfie.api as dxApi';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';

const { section, control, settingRow, actionButton, buttonControl, editInput, segments, copyButton, copyText, emptyList } = dxComponents;
const { routeLabel } = dxRouting;
const searchFrom = 8, restoreFor = 600, deviceLimit = 8;

const plural = (n, one, few, many) => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? one :
	n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

const routeText = route => !route ? '' : route.rule ? route.rule + ' · ' + routeLabel(route) : routeLabel(route);
const isDirect = route => route?.kind === 'direct';
const isVpn = route => ['auto', 'node'].includes(route?.kind);

// The reader fills in the name of the application and sends it to any assistant.
const question = (groups, several) => [
	'Приложение: [впиши название]',
	'',
	'Оно не работает без VPN. Ниже домены, к которым ' + (several ? 'обращались устройства' : 'обращалось устройство') + ', пока приложение было открыто.',
	'Какие из них нужно открывать через VPN, чтобы приложение заработало? Не включай рекламу, аналитику и служебные домены самого устройства.',
	'Если нужны почти все поддомены, укажи только основной домен. Ответь списком, по одному домену в строке.',
	'',
	...groups.flatMap(group => [group.base, ...group.hosts.filter(host => host !== group.base).map(host => '- ' + host)])
].join('\n');

function bindCapture(ui) {
	const state = ui.capture = { phase: 'idle', id: '', devices: new Set(), macs: [], from: '', groups: new Map(), count: 0, selected: new Set(),
		filter: 'all', search: '', list: '', elapsed: 0, full: false, error: '' };
	let card, timer, restored = false, request = 0, choosing = null;
	const deviceName = mac => {
		const item = ui.data.management.devices.find(device => device.mac === mac);
		return item?.alias || item?.name || mac;
	};
	const deviceNames = macs => {
		const names = macs.map(deviceName);
		return names.length > 3 ? names.slice(0, 2).join(', ') + ' и еще ' + (names.length - 2) : names.join(', ');
	};
	const isUnnamed = item => !item.alias && [item.ip, item.mac].includes(item.name);
	// Only what the device in the filter has opened.
	const seenBy = visits => state.from ? (visits.has(state.from) ? [visits.get(state.from)] : []) : [...visits.values()];
	const visibleHosts = group => [...group.hosts.keys()].filter(host => seenBy(group.hosts.get(host)).length);
	const visibleRoutes = group => [...group.hosts.values()].flatMap(seenBy);

	const clear = () => {
		Object.assign(state, { id: '', macs: [], from: '', groups: new Map(), count: 0, selected: new Set(), filter: 'all', search: '', elapsed: 0, full: false, error: '' });
		search.value = '';
		rows.clear();
		list.replaceChildren();
	};
	const accept = reply => {
		if (reply.id !== state.id) {
			clear();
			state.id = reply.id;
		}
		if (!state.macs.length) {
			state.macs = reply.macs;
			state.devices = new Set(reply.macs);
		}
		state.elapsed = reply.elapsed;
		state.full = reply.full;
		// A late reply can repeat the hosts that are already here.
		for (const { host, base, route, device } of reply.hosts.slice(Math.max(0, state.count - reply.offset))) {
			const group = state.groups.get(base) ?? { base, hosts: new Map() };
			// Devices can have different routes to the same host.
			group.hosts.set(host, (group.hosts.get(host) ?? new Map()).set(state.macs[device], route));
			state.groups.set(base, group);
			state.count++;
		}
		if (reply.state === 'failed')
			state.error = 'Не удалось начать сбор. Попробуй еще раз';
		state.phase = reply.state === 'failed' ? 'idle' : reply.state === 'done' ? 'done' :
			state.phase === 'stopping' ? 'stopping' : reply.state;
	};
	const poll = async () => {
		const own = request;
		let reply;
		try {
			reply = await dxApi.manage('capture_read', { id: state.id, from: state.count });
		} catch {}
		if (own !== request || !ui.panel.isConnected)
			return;
		if (reply?.id)
			accept(reply);
		else if (reply)
			state.phase = state.count ? 'done' : 'idle';
		update();
		if (!['idle', 'done'].includes(state.phase))
			timer = window.setTimeout(poll, 1000);
	};
	const follow = () => {
		window.clearTimeout(timer);
		request++;
		return poll();
	};
	const start = async () => {
		clear();
		choosing = false;
		state.phase = 'starting';
		update();
		let reply;
		try {
			reply = await dxApi.manage('capture_start', { macs: [...state.devices] });
		} catch {}
		if (reply?.state === 'starting')
			return follow();
		state.phase = 'idle';
		state.error = reply?.state === 'invalid' ? 'Выбранного устройства нет в сети. Обнови список во вкладке «Устройства»' :
			'Не удалось начать сбор. Попробуй еще раз';
		update();
	};
	const finish = async () => {
		state.phase = 'stopping';
		update();
		try {
			await dxApi.manage('capture_stop', {});
		} catch {
			state.phase = 'running';
			state.error = 'Не удалось остановить сбор. Попробуй еще раз';
		}
		follow();
	};
	// The router keeps collecting while the page is closed, for example when the application runs on the same phone.
	const restore = async () => {
		restored = true;
		const own = request;
		try {
			const reply = await dxApi.manage('capture_read', {});
			if (own !== request || state.phase !== 'idle' || !reply.id || reply.state === 'failed' ||
				(reply.state === 'done' && (reply.age > restoreFor || !reply.hosts.length)))
				return;
			accept(reply);
			update();
			if (state.phase !== 'done')
				timer = window.setTimeout(poll, 1000);
		} catch {}
	};

	const picker = E('div', { class: 'dx-list-card dx-capture-picker' });
	const source = E('div', { class: 'dx-row dx-capture-source' });
	const status = E('div', { class: 'dx-row dx-capture-status' });
	const caption = E('span', {}), hint = E('span', { class: 'dx-help dx-description' }), time = E('span', { class: 'dx-value dx-capture-time' });
	const marker = E('span', { class: 'dx-dot dx-good dx-capture-dot', 'aria-hidden': 'true' });
	const toggle = E('span', { class: 'dx-capture-toggle' });
	status.append(marker, E('span', { class: 'dx-label', role: 'status' }, [caption, hint]), time, toggle);
	const note = E('p', { class: 'dx-note dx-help dx-capture-note' });
	const error = E('div', { class: 'dx-action-error', role: 'alert' });
	const filters = E('div', { class: 'dx-row dx-capture-filters' });
	const search = editInput('dx-capture-search', 'Поиск по доменам', '', { type: 'search', placeholder: 'Поиск' });
	const list = E('div', { class: 'dx-capture-list' });
	const empty = E('div');
	const copied = copyButton({ action: 'capture_copy', label: 'Скопировать домены с вопросом', text: 'Скопировать',
		success: 'Скопировано', feedbackMs: 2000, copy: async button => {
			const ok = await copyText(question([...state.groups.values()].map(group => ({ base: group.base, hosts: visibleHosts(group) })).filter(group => group.hosts.length),
				!state.from && state.macs.length > 1), button.parentElement);
			ui.notify(ok ? 'Домены скопированы вместе с вопросом. Впиши название приложения и отправь ИИ' : 'Не удалось скопировать');
			return ok;
		} });
	const advice = settingRow('Не знаешь, что выбрать?',
		'Скопируй домены и отправь ИИ, например ChatGPT или Claude. Домены из ответа вставь в «Мои списки»', copied,
		{ className: 'dx-capture-advice' });
	const footer = E('div', { class: 'dx-row dx-capture-footer' });
	search.addEventListener('input', () => { state.search = search.value.trim().toLowerCase(); update(); });

	const check = (value, label = value) => {
		const box = E('input', { type: 'checkbox', class: 'dx-capture-check', id: 'dx-capture-' + value, 'aria-label': label });
		box.addEventListener('change', () => {
			box.checked ? state.selected.add(value) : state.selected.delete(value);
			// The base domain already covers its subdomains.
			if (box.checked)
				for (const host of state.groups.get(value)?.hosts.keys() ?? [])
					if (host !== value)
						state.selected.delete(host);
			update();
		});
		return box;
	};
	const rows = new Map();
	const groupRow = group => {
		const box = check(group.base);
		const about = E('span', { class: 'dx-help dx-description' }), count = E('span', { class: 'dx-help dx-list-count' });
		const hosts = E('div', { class: 'dx-list-content' }), known = new Map();
		const body = E('div', { class: 'dx-list-body', inert: '' }, [hosts]);
		let open = false;
		const expand = buttonControl([E('span', { class: 'dx-chevron' })], () => { open = !open; sync(); }, false, 'dx-list-toggle',
			{ 'aria-label': 'Поддомены ' + group.base });
		const head = E('label', { class: 'dx-row dx-list-head dx-capture-head' }, [box,
			E('span', { class: 'dx-label' }, [group.base, about]), count, expand]);
		const element = E('div', { class: 'dx-list-card' }, [head, body]);
		const sync = () => {
			const names = [...group.hosts.keys()].filter(host => host !== group.base);
			for (const host of names) {
				if (known.has(host))
					continue;
				const item = check(host), via = E('span', { class: 'dx-help dx-capture-via' });
				const line = E('label', { class: 'dx-row dx-capture-host' }, [item, E('span', { class: 'dx-label' }, host), via]);
				known.set(host, { item, via, line });
				hosts.append(line);
			}
			const whole = state.selected.has(group.base);
			box.checked = whole;
			box.indeterminate = !whole && names.some(host => state.selected.has(host));
			const routes = new Set(visibleRoutes(group).map(routeText));
			const several = state.macs.length > 1 && !state.from;
			const owners = host => state.macs.filter(mac => group.hosts.get(host).has(mac));
			const groupOwners = state.macs.filter(mac => [...group.hosts.values()].some(visits => visits.has(mac)));
			let shown = 0;
			for (const [host, { item, via, line }] of known) {
				const own = seenBy(group.hosts.get(host));
				line.hidden = !own.length;
				shown += own.length ? 1 : 0;
				via.textContent = [...(routes.size > 1 ? new Set(own.map(routeText)) : []),
					...(several && groupOwners.length > 1 ? [deviceNames(owners(host))] : [])].filter(Boolean).join(' · ');
				via.hidden = !via.textContent;
				item.checked = whole || state.selected.has(host);
				item.disabled = whole;
			}
			about.textContent = [routes.size > 1 ? 'Разные маршруты' : [...routes][0], several ? deviceNames(groupOwners) : ''].filter(Boolean).join(' · ');
			count.textContent = shown ? plural(shown, 'поддомен', 'поддомена', 'поддоменов') : '';
			expand.hidden = !shown;
			expand.setAttribute('aria-expanded', String(open));
			body.inert = !open;
		};
		return { element, sync };
	};

	const updateStatus = () => {
		const running = state.phase === 'running', found = state.groups.size, several = state.macs.length > 1;
		marker.hidden = !running;
		time.hidden = !running;
		time.textContent = clock(state.elapsed);
		const text = { starting: 'Запускаем сбор…', stopping: 'Останавливаем сбор…', done: 'Сбор завершен' }[state.phase] ??
			(several ? 'Собираем с ' + state.macs.length + ' устройств' : 'Открой приложение на этом устройстве');
		if (caption.textContent !== text)
			caption.textContent = text;
		const about = running && several ? 'Сделай на нужном устройстве то, что не работает. Если не знаешь, какое это устройство, выключи его и включи снова: при запуске оно обычно обращается к своим сайтам' :
			running ? 'Если оно уже открыто, закрой его полностью и запусти снова. Сделай то, что не работает: включи видео или войди в аккаунт' :
			state.phase !== 'done' ? '' : !found ? 'Доменов нет' : state.full ? 'Собраны первые 500 адресов' :
			'Найдено: ' + plural(found, 'домен', 'домена', 'доменов');
		if (hint.textContent !== about)
			hint.textContent = about;
		hint.hidden = !about;
	};
	const addSelected = () => {
		const values = [...state.selected].map(host => 'domain:' + host);
		const target = footer.querySelector('select').value;
		ui.addEntryToList(target, values[0]);
		const key = target === 'new' ? [...ui.listDrafts.keys()].at(-1) : target;
		for (const value of values.slice(1))
			ui.addEntryToList(key, value);
		state.selected.clear();
		ui.notify((values.length === 1 ? 'Домен добавлен' : 'Добавлено: ' + plural(values.length, 'домен', 'домена', 'доменов')) +
			'. Проверь список и нажми «Сохранить»');
		update();
	};
	const pick = macs => {
		state.devices = new Set(macs);
		state.error = '';
		update();
	};
	const drawPicker = (live, active) => {
		const open = choosing ?? (!state.devices.size && !active);
		const count = state.devices.size, full = count >= deviceLimit;
		const focus = picker.contains(document.activeElement) && document.activeElement.id;
		const scroll = picker.querySelector('.dx-capture-devices')?.scrollTop ?? 0;
		const unnamed = live.filter(isUnnamed).map(item => item.mac).slice(0, deviceLimit);
		const expand = buttonControl([E('span', { class: 'dx-chevron' })], () => {
			choosing = expand.getAttribute('aria-expanded') !== 'true';
			expand.setAttribute('aria-expanded', String(choosing));
			body.inert = !choosing;
		}, false, 'dx-list-toggle', { id: 'dx-capture-choose', 'aria-expanded': String(open), 'aria-label': 'Выбор устройств' });
		const quick = [];
		if (unnamed.length > 1 && !unnamed.every(mac => state.devices.has(mac)))
			quick.push(actionButton('Выбрать без имени: ' + unnamed.length, () => pick(unnamed), active));
		if (count > 1)
			quick.push(actionButton('Снять выбор', () => pick([]), active));
		quick.forEach((button, index) => button.id = 'dx-capture-quick-' + index);
		const body = E('div', { class: 'dx-list-body' }, [E('div', { class: 'dx-list-content' }, [
			E('div', { class: 'dx-row dx-capture-quick' }, [E('span', { class: 'dx-help dx-label' }, full ? 'Выбрано 8 устройств, больше за раз нельзя' :
				'Не знаешь, какое устройство нужно? Выбери несколько, возле каждого домена будет видно, чей он'), ...quick]),
			E('div', { class: 'dx-capture-devices' }, live.map(item => {
				const box = E('input', { type: 'checkbox', class: 'dx-capture-check', id: 'dx-capture-device-' + item.mac.replace(/:/g, '') });
				box.checked = state.devices.has(item.mac);
				box.disabled = active || (full && !box.checked);
				box.addEventListener('change', () => {
					// The list must not close under the pointer after the first choice.
					choosing = true;
					pick(box.checked ? [...state.devices, item.mac] : [...state.devices].filter(mac => mac !== item.mac));
				});
				const name = item.alias || item.name;
				return E('label', { class: 'dx-row dx-capture-head' }, [box, E('span', { class: 'dx-label' }, [name,
					E('span', { class: 'dx-help dx-description' }, [item.ip, item.mac].filter(value => value !== name).join(' · '))])]);
			}))
		])]);
		body.inert = !open;
		picker.replaceChildren(E('div', { class: 'dx-row dx-list-head' }, [E('span', { class: 'dx-label' }, ['Устройства',
			E('span', { class: 'dx-help dx-description' }, count ? deviceNames([...state.devices]) : 'Выбери одно или несколько')]),
			expand]), body);
		picker.querySelector('.dx-capture-devices').scrollTop = scroll;
		if (focus)
			(document.getElementById(focus) ?? expand).focus({ preventScroll: true });
	};
	const drawSource = () => {
		const found = mac => [...state.groups.values()].filter(group => [...group.hosts.values()].some(visits => visits.has(mac))).length;
		const fields = control('Чьи домены', [['', 'Все устройства'], ...state.macs.map(mac => [mac, deviceName(mac) + ' · ' + found(mac)])],
			state.from, value => { state.from = value; update(); }, false, 'dx-capture-from');
		const rename = actionButton('Переименовать', () => {
			const id = 'dx-dev-' + state.from.replace(/:/g, '') + '-name-edit';
			window.location.hash = '#devices';
			setTimeout(() => {
				const button = document.getElementById(id);
				button?.scrollIntoView({ block: 'center' });
				button?.click();
			}, 300);
		}, false, { icon: 'pencil' });
		source.replaceChildren(...fields, ...(state.from && L.hasViewPermission() ? [rename] : []));
	};
	const drawControls = () => {
		const active = ['starting', 'running', 'stopping'].includes(state.phase);
		const live = ui.data.management.devices.filter(item => item.ip);
		// The router refuses devices that have gone offline.
		if (!active)
			for (const mac of state.devices)
				if (!live.some(item => item.mac === mac))
					state.devices.delete(mac);
		drawPicker(live, active);
		const direct = live.filter(item => state.devices.has(item.mac) && item.target === '@direct').map(item => item.mac);
		note.textContent = !live.length ? 'Нет устройств в сети' : !direct.length ? '' :
			(state.devices.size === 1 ? 'Это устройство работает без VPN' : 'Без VPN работает: ' + deviceNames(direct)) +
			'. Списки не действуют, пока во вкладке «Устройства» выбрано «Все напрямую»';
		note.hidden = !note.textContent;
		const button = active ? actionButton('Остановить', finish, state.phase !== 'running') :
			actionButton(state.phase === 'done' ? 'Собрать снова' : 'Начать', start, !state.devices.size || !L.hasViewPermission(),
				{ variant: state.phase === 'done' ? 'secondary' : 'primary' });
		button.id = 'dx-capture-run';
		const focused = toggle.contains(document.activeElement);
		toggle.replaceChildren(button);
		if (focused)
			button.focus({ preventScroll: true });
	};
	const drawFooter = () => {
		const lists = [...ui.data.management.lists.map(item => ui.listDrafts.get(item.id) ?? item),
			...[...ui.listDrafts.values()].filter(item => !item.id)].filter(item => !item.remove);
		const unnamed = lists.find(item => !item.id && !item.name.trim());
		const options = [...(unnamed ? [] : [['new', 'Новый список']]), ...lists.map(item => [item.id || item.key, item.name.trim() || 'Без названия'])];
		if (!options.some(([id]) => id === state.list))
			state.list = options[0][0];
		const [, select] = control('Список', options, state.list, value => { state.list = value; }, false, 'dx-capture-list');
		select.setAttribute('aria-label', 'Добавить в список');
		footer.replaceChildren(E('span', { class: 'dx-label' }, 'Выбрано ' + state.selected.size), select,
			actionButton('Добавить', addSelected, false, { icon: 'plus', variant: 'primary', className: 'dx-capture-add' }));
	};
	let controlsKey, footerKey, filtersKey, sourceKey, sourceFrom;
	const update = () => {
		if (!card)
			return;
		const all = [...state.groups.values()], groups = all.filter(group => visibleHosts(group).length), idle = state.phase === 'idle';
		const key = JSON.stringify([state.phase, [...state.devices], ui.data.management.devices]);
		if (key !== controlsKey) {
			controlsKey = key;
			drawControls();
		}
		intro.hidden = !idle;
		status.classList.toggle('dx-capture-idle', idle);
		caption.parentElement.hidden = idle;
		error.hidden = !state.error;
		error.textContent = state.error;
		updateStatus();
		source.hidden = state.macs.length < 2 || !all.length;
		const nextSource = JSON.stringify([state.from, state.macs, state.count, ui.data.management.devices]);
		// An open list of options would close, so the numbers wait for the next update.
		if (!source.hidden && nextSource !== sourceKey && !(state.phase === 'running' && source.contains(document.activeElement) && state.from === sourceFrom)) {
			sourceKey = nextSource;
			sourceFrom = state.from;
			const focused = source.contains(document.activeElement);
			drawSource();
			if (focused)
				source.querySelector('select')?.focus({ preventScroll: true });
		}
		for (const group of all) {
			if (!rows.has(group.base))
				rows.set(group.base, groupRow(group));
			const { element, sync } = rows.get(group.base);
			if (!element.parentElement)
				list.append(element);
			sync();
			const names = visibleHosts(group), routes = visibleRoutes(group);
			element.hidden = !names.length || (state.filter === 'direct' && !routes.some(isDirect)) || (state.filter === 'vpn' && !routes.some(isVpn)) ||
				(!!state.search && ![...names, group.base].some(host => host.includes(state.search)));
		}
		const count = match => groups.filter(group => visibleRoutes(group).some(match)).length;
		const direct = count(isDirect), vpn = count(isVpn);
		filters.hidden = !all.length;
		const filterKey = JSON.stringify([state.filter, groups.length, direct, vpn]);
		if (filterKey !== filtersKey) {
			filtersKey = filterKey;
			const focus = filters.contains(document.activeElement) && document.activeElement.dataset.dxAction;
			const buttons = segments('Маршрут', [['all', 'Все ' + groups.length], ['direct', 'Напрямую ' + direct], ['vpn', 'Через VPN ' + vpn]],
				state.filter, value => { state.filter = value; update(); }, { key: 'capture_', disabled: () => false });
			if (!filters.contains(search))
				filters.append(E('span'), search);
			filters.firstElementChild.replaceWith(buttons);
			if (focus)
				filters.querySelector(`[data-dx-action="${focus}"]`)?.focus({ preventScroll: true });
		}
		search.hidden = groups.length <= searchFrom && !state.search;
		const visible = groups.some(group => !rows.get(group.base).element.hidden);
		const message = idle || visible ? '' : all.length ? (groups.length ? 'Совпадений нет' : 'Это устройство ни к чему не обращалось') : state.phase === 'done' ?
			(state.macs.length > 1 ? 'Устройства ни к чему не обращались.' : 'Устройство ни к чему не обращалось.') + ' Закрой приложение полностью и собери домены еще раз' :
			state.phase === 'running' ? 'Ждем домены…' : '';
		empty.replaceChildren(...(message ? [emptyList(message)] : []));
		advice.hidden = state.phase !== 'done' || !groups.length;
		footer.hidden = !state.selected.size;
		const lists = [...ui.data.management.lists, ...ui.listDrafts.values()].map(item => [item.id || item.key, item.name, !!item.remove]);
		const nextFooter = JSON.stringify([[...state.selected], lists]);
		if (nextFooter !== footerKey) {
			footerKey = nextFooter;
			drawFooter();
		}
	};
	const intro = E('p', { class: 'dx-note dx-help dx-capture-intro' },
		'Покажет, к каким сайтам обращается телевизор, телефон или принтер. Нужные домены можно сразу добавить в список');
	ui.captureSection = () => {
		if (!card) {
			card = section('Сбор доменов', [intro, picker, note, status, error, source, filters, list, empty, advice, footer]);
			card.classList.add('dx-capture');
			card.id = 'dx-capture';
		}
		update();
		if (!restored && L.hasViewPermission())
			restore();
		return card;
	};
	ui.captureDevice = mac => {
		if (['idle', 'done'].includes(state.phase)) {
			request++;
			restored = true;
			clear();
			state.devices = new Set([mac]);
			choosing = false;
			state.phase = 'idle';
		}
		window.location.hash = '#sites';
		setTimeout(() => {
			card?.scrollIntoView({ block: 'start' });
			document.getElementById('dx-capture-run')?.focus({ preventScroll: true });
		}, 250);
	};
}

return baseclass.extend({ bindCapture });
