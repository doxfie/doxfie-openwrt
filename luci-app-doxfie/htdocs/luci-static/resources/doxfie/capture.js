'use strict';
'require baseclass';
'require doxfie.api as dxApi';
'require doxfie.components as dxComponents';
'require doxfie.routing as dxRouting';

const { section, control, settingRow, actionButton, disclosure, heightMotion, motionAllowed, statusTransition, editInput, segments, copyButton, copyText, emptyList } = dxComponents;
const { routeLabel } = dxRouting;
const searchFrom = 8, restoreFor = 600, deviceLimit = 8;

const plural = (n, one, few, many) => n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? one :
	n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many);
const clock = seconds => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');

const routeText = route => !route ? '' : route.rule ? route.rule + ' · ' + routeLabel(route) : routeLabel(route);
// Only the exact address: the head of the group adds the base domain with everything under it.
const hostEntry = (host, base) => (host === base ? 'full:' : 'domain:') + host;
const isDirect = route => route?.kind === 'direct';
const isVpn = route => ['auto', 'node'].includes(route?.kind);
// Every domain belongs to one filter, so the numbers add up.
const routeFilter = routes => routes.every(isDirect) ? 'direct' : routes.every(isVpn) ? 'vpn' : 'other';
const routesLabel = routes => {
	const texts = new Set(routes.map(routeText)), labels = new Set(routes.map(route => route ? routeLabel(route) : ''));
	return texts.size === 1 ? [...texts][0] : labels.size === 1 ? [...labels][0] : routes.every(isVpn) ? 'Через VPN' : 'Разные маршруты';
};

// The reader fills in the name of the application and sends it to any assistant.
const question = (groups, several) => [
	'Приложение: [впиши название]',
	'',
	'Оно не работает без VPN. Ниже домены, к которым ' + (several ? 'обращались устройства' : 'обращалось устройство') + ', пока приложение было открыто.',
	'Какие из них нужно открывать через VPN, чтобы приложение заработало? Не включай рекламу, аналитику и служебные домены самого устройства.',
	'Если нужны почти все поддомены, укажи только основной домен. Но не предлагай целиком общие домены вроде google.com, gstatic.com или cloudflare.com: ими пользуются и другие сайты, для них укажи только нужные поддомены. Ответь списком, по одному домену в строке.',
	'',
	...groups.flatMap(group => [group.base, ...group.hosts.filter(host => host !== group.base).map(host => '- ' + host)])
].join('\n');

// The dashboard draws the tab first because its listener was added earlier.
function openTab(hash, find, block, done) {
	window.addEventListener('hashchange', () => requestAnimationFrame(() => {
		const target = find();
		if (!target?.isConnected)
			return;
		let timer;
		// Focus would stop the smooth scrolling, so it waits for the end.
		const finish = () => {
			window.clearTimeout(timer);
			document.removeEventListener('scrollend', finish);
			if (target.isConnected)
				done(target);
		};
		document.addEventListener('scrollend', finish);
		timer = window.setTimeout(finish, 1200);
		target.scrollIntoView({ block, behavior: motionAllowed.matches ? 'smooth' : 'instant' });
	}), { once: true });
	window.location.hash = hash;
}

function bindCapture(ui) {
	const state = ui.capture = { phase: 'idle', id: '', devices: new Set(), macs: [], from: '', groups: new Map(), count: 0, selected: new Set(),
		filter: 'all', search: '', list: '', elapsed: 0, full: false, error: '' };
	let card, timer, restored = false, request = 0, choosing = false;
	const deviceName = mac => {
		const item = ui.data.management.devices.find(device => device.mac === mac);
		return item?.alias || item?.name || mac;
	};
	const unnamed = mac => {
		const item = ui.data.management.devices.find(device => device.mac === mac);
		return !!item && !item.alias && (!item.name || [item.ip, item.mac].includes(item.name));
	};
	const deviceNames = macs => {
		const names = macs.map(deviceName);
		return names.length > 3 ? names.slice(0, 2).join(', ') + ' и еще ' + (names.length - 2) : names.join(', ');
	};
	// Only what the device in the filter has opened.
	const seenBy = visits => state.from ? (visits.has(state.from) ? [visits.get(state.from)] : []) : [...visits.values()];
	const visibleHosts = group => [...group.hosts.keys()].filter(host => seenBy(group.hosts.get(host)).length);
	// Only the devices that have opened something.
	const activeMacs = (groups = [...state.groups.values()]) => state.macs.filter(mac =>
		groups.some(group => [...group.hosts.values()].some(visits => visits.has(mac))));
	const visibleRoutes = group => [...group.hosts.values()].flatMap(seenBy);

	// Change the height of the card smoothly, like the other cards do.
	const animated = change => {
		const box = card?.isConnected && card.querySelector('.dx-card');
		const resize = box && heightMotion(box);
		// A quick second click would otherwise measure the height of the unfinished animation.
		if (resize)
			box.getAnimations().forEach(animation => animation.cancel());
		change();
		resize?.(box);
	};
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
		const { phase, count } = state;
		if (reply?.id)
			accept(reply);
		else if (reply)
			state.phase = state.count ? 'done' : 'idle';
		if (phase !== state.phase || count !== state.count)
			animated(update);
		else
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
		animated(() => {
			clear();
			choosing = false;
			state.phase = 'starting';
			update();
		});
		let reply;
		try {
			reply = await dxApi.manage('capture_start', { macs: [...state.devices] });
		} catch {}
		if (reply?.state === 'starting')
			return follow();
		state.phase = 'idle';
		state.error = reply?.state === 'invalid' ? 'Выбранного устройства нет в сети. Обнови список во вкладке «Устройства»' :
			'Не удалось начать сбор. Попробуй еще раз';
		animated(update);
	};
	const finish = async () => {
		state.phase = 'stopping';
		animated(update);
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
			animated(update);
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
	const title = E('span', { class: 'dx-capture-title' }, [marker, caption]);
	status.append(E('span', { class: 'dx-label', role: 'status' }, [title, hint]), time, toggle);
	const note = E('p', { class: 'dx-note dx-help dx-capture-note' });
	const error = E('div', { class: 'dx-action-error dx-tab-enter', role: 'alert' });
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
		'Скопируй домены и отправь ИИ, например ChatGPT или Claude', copied,
		{ className: 'dx-capture-advice' });
	const footer = E('div', { class: 'dx-row dx-capture-footer' });
	search.addEventListener('input', () => { state.search = search.value.trim().toLowerCase(); animated(update); });

	const check = (id, label, change) => {
		const box = E('input', { type: 'checkbox', class: 'dx-capture-check', id: 'dx-capture-' + id, 'aria-label': label });
		box.addEventListener('change', () => animated(() => { change(box.checked); update(); }));
		return box;
	};
	const choose = (entries, chosen) => entries.forEach(entry => state.selected[chosen ? 'add' : 'delete'](entry));
	const rows = new Map();
	const groupRow = group => {
		const { base } = group, whole = 'domain:' + base;
		const found = hosts => hosts.map(host => hostEntry(host, base));
		// A single address is shown instead of its domain.
		const single = () => {
			const hosts = visibleHosts(group);
			return hosts.length === 1 && hosts[0] !== base ? hosts[0] : '';
		};
		// The head adds exactly what it shows.
		const box = check(base, base, chosen => {
			choose([whole, ...found([...group.hosts.keys()])], false);
			choose([single() ? hostEntry(single(), base) : whole], chosen);
		});
		const wholeBox = check('whole-' + base, 'Весь домен ' + base, chosen => {
			choose(found([...group.hosts.keys()]), false);
			choose([whole], chosen);
		});
		const name = E('span', {}, base), about = E('span', { class: 'dx-help dx-description' }), count = E('span', { class: 'dx-help dx-list-count' });
		const wholeLine = E('label', { class: 'dx-row dx-capture-host' }, [wholeBox,
			E('span', { class: 'dx-label' }, ['Весь домен ' + base,
				E('span', { class: 'dx-help dx-description' }, 'Добавит все поддомены, не только найденные')])]);
		const hosts = E('div', { class: 'dx-list-content' }, [wholeLine]);
		const known = new Map();
		const { body, toggle: expand } = disclosure('capture-' + base, hosts, false, () => {});
		expand.setAttribute('aria-label', 'Адреса ' + base);
		const head = E('label', { class: 'dx-row dx-list-head dx-capture-head' }, [box,
			E('span', { class: 'dx-label' }, [name, about]), count, expand]);
		const element = E('div', { class: 'dx-list-card' }, [head, body]);
		element.addEventListener('animationend', event => event.target === element && element.classList.remove('dx-tab-enter'));
		const sync = () => {
			for (const host of group.hosts.keys()) {
				if (known.has(host))
					continue;
				const text = host === base ? 'Только ' + host : host;
				const item = check('host-' + host, text, chosen => choose(found([host]), chosen));
				const via = E('span', { class: 'dx-help dx-capture-via' });
				const line = E('label', { class: 'dx-row dx-capture-host' }, [item, E('span', { class: 'dx-label' }, text), via]);
				known.set(host, { item, via, line });
				hosts.append(line);
			}
			const all = state.selected.has(whole), visible = visibleHosts(group), only = single();
			const chosen = found([...group.hosts.keys()]).filter(entry => state.selected.has(entry)).length;
			wholeBox.checked = all;
			box.checked = all || (!!only && state.selected.has(hostEntry(only, base)));
			box.indeterminate = !box.checked && chosen > 0;
			const routes = new Set(visibleRoutes(group).map(routeText));
			const several = !state.from && activeMacs().length > 1;
			const owners = host => state.macs.filter(mac => group.hosts.get(host).has(mac));
			const groupOwners = activeMacs([group]);
			for (const [host, { item, via, line }] of known) {
				const own = seenBy(group.hosts.get(host));
				// The head already shows a single address.
				line.hidden = !own.length || (visible.length === 1 && routes.size < 2);
				via.textContent = [...(routes.size > 1 ? new Set(own.map(routeText)) : []),
					...(several && groupOwners.length > 1 ? [deviceNames(owners(host))] : [])].filter(Boolean).join(' · ');
				via.hidden = !via.textContent;
				item.checked = all || state.selected.has(hostEntry(host, base));
				item.disabled = all;
			}
			const names = visible.filter(host => host !== base).length;
			about.textContent = [routesLabel(visibleRoutes(group)), several ? deviceNames(groupOwners) : ''].filter(Boolean).join(' · ');
			wholeLine.hidden = !only;
			expand.hidden = [...hosts.children].every(line => line.hidden);
			const title = only && !all ? only : base;
			if (name.textContent !== title) {
				name.textContent = title;
				box.setAttribute('aria-label', title);
			}
			count.textContent = names && title === base ? plural(names, 'поддомен', 'поддомена', 'поддоменов') : '';
		};
		const show = visible => {
			if (visible && element.hidden)
				element.classList.add('dx-tab-enter');
			element.hidden = !visible;
		};
		return { element, sync, show };
	};

	const updateStatus = () => {
		// Keep the hint while stopping, otherwise the card changes its height twice.
		const running = ['running', 'stopping'].includes(state.phase), found = state.groups.size, several = state.macs.length > 1;
		marker.hidden = !running;
		time.hidden = !running;
		time.textContent = clock(state.elapsed);
		const idle = state.phase === 'idle';
		const text = idle ? '' : { starting: 'Запускаем сбор…', stopping: 'Останавливаем сбор…', done: 'Сбор завершен' }[state.phase] ??
			(several ? 'Собираем с ' + state.macs.length + ' устройств' : 'Открой приложение на этом устройстве');
		if (caption.textContent !== text)
			caption.textContent = text;
		const owners = several ? activeMacs() : [];
		const owner = owners.length === 1 ? (found === 1 ? ' у ' : ', все у ') + deviceName(owners[0]) : '';
		const about = running && several ? 'Перезапусти приложение или устройство и повтори то, что не работает' :
			running ? 'Если оно уже открыто, закрой его полностью и запусти снова' :
			idle ? 'Узнай, к каким сайтам обращается приложение или устройство, и добавь нужные в список' :
			state.phase !== 'done' ? '' : !found ? 'Доменов нет' : state.full ? 'Собраны первые 500 адресов' + owner :
			'Найдено: ' + plural(found, 'домен', 'домена', 'доменов') + owner;
		if (hint.textContent !== about)
			hint.textContent = about;
		hint.hidden = !about;
	};
	const addSelected = async () => {
		const values = [...state.selected];
		const target = footer.querySelector('select').value;
		const entries = ui.listDrafts.get(target)?.entries ?? ui.data.management.lists.find(item => item.id === target)?.entries ?? [];
		const added = values.filter(value => !entries.includes(value));
		checking = true;
		add.setPending(true);
		const warnings = added.length ? await ui.checkEntries(target, added) : [];
		checking = false;
		add.setPending(false);
		if (!card.isConnected || (warnings.length && !await ui.confirmOverlap(warnings, 'Добавить')))
			return;
		ui.addEntryToList(target, values[0]);
		const key = target === 'new' ? [...ui.listDrafts.keys()].at(-1) : target;
		for (const value of values.slice(1))
			ui.addEntryToList(key, value);
		values.forEach(value => state.selected.delete(value));
		ui.notify((values.length === 1 ? 'Домен добавлен' : 'Добавлено: ' + plural(values.length, 'домен', 'домена', 'доменов')) +
			'. Проверь список и нажми «Сохранить»');
		animated(update);
	};
	const pick = macs => {
		state.devices = new Set(macs);
		state.error = '';
		animated(update);
	};
	const choice = E('span', { class: 'dx-help dx-description', role: 'status' });
	let choiceText = null, choiceNames = false, choiceTimer = null;
	const drawChoice = () => {
		const count = state.devices.size;
		const text = count ? deviceNames([...state.devices]) + (count >= deviceLimit ? '. Больше 8 за раз нельзя' : '') :
			choiceTimer ? 'Выбери хотя бы одно устройство' : 'Если не знаешь, какое нужно, выбери несколько';
		if (text === choiceText)
			return;
		// The names answer a click, so they change at once. Only one hint fades into another.
		choice.replaceChildren(statusTransition(count || choiceNames ? null : choiceText, text));
		choiceText = text;
		choiceNames = count > 0;
	};
	const askChoice = () => {
		window.clearTimeout(choiceTimer);
		choiceTimer = window.setTimeout(() => {
			choiceTimer = null;
			drawChoice();
		}, 4000);
		drawChoice();
	};
	const drawPicker = (live, active) => {
		const open = choosing;
		const count = state.devices.size, full = count >= deviceLimit;
		const focus = picker.contains(document.activeElement) && document.activeElement.id;
		const content = E('div', { class: 'dx-list-content' }, [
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
		]);
		const { body, toggle: expand } = disclosure('capture-devices', content, open, opened => { choosing = opened; });
		expand.id = 'dx-capture-choose';
		expand.setAttribute('aria-label', 'Выбор устройств');
		drawChoice();
		picker.replaceChildren(E('div', { class: 'dx-row dx-list-head' }, [E('span', { class: 'dx-label' }, ['Устройства', choice]),
			expand]), body);
		if (focus)
			(document.getElementById(focus) ?? expand).focus({ preventScroll: true });
	};
	const drawSource = () => {
		const owners = activeMacs(), single = owners.length === 1;
		const found = mac => [...state.groups.values()].filter(group => activeMacs([group]).includes(mac)).length;
		const fields = single ? [E('span', { class: 'dx-label' }, 'Устройство без имени')] : control('Чьи домены', [['', 'Все устройства'], ...state.macs.map(mac => [mac, deviceName(mac) + ' · ' + found(mac)])],
			state.from, value => { state.from = value; animated(update); }, false, 'dx-capture-from');
		const rename = actionButton('Переименовать', () => {
			const id = 'dx-dev-' + (single ? owners[0] : state.from).replace(/:/g, '') + '-name-edit';
			openTab('#devices', () => document.getElementById(id), 'center', button => button.click());
		}, false, { icon: 'pencil' });
		source.replaceChildren(...fields, ...((single || state.from) && L.hasViewPermission() ? [rename] : []));
	};
	const begin = () => {
		if (state.devices.size)
			return start();
		const expand = document.getElementById('dx-capture-choose');
		// The opened list already shows what to do. Ask only if the user has seen it and chosen nothing.
		if (expand.getAttribute('aria-expanded') !== 'true')
			expand.click();
		else
			askChoice();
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
		const button = active ? actionButton('Остановить', finish, state.phase !== 'running', { icon: 'square' }) :
			actionButton(state.phase === 'done' ? 'Собрать снова' : 'Начать', begin, !live.length || !L.hasViewPermission(),
				state.phase === 'done' ? { icon: 'rotate-cw' } : { icon: 'play', variant: 'primary' });
		button.id = 'dx-capture-run';
		const focused = toggle.contains(document.activeElement);
		toggle.replaceChildren(button);
		if (focused)
			button.focus({ preventScroll: true });
	};
	let add, checking = false;
	const drawFooter = () => {
		const lists = [...ui.data.management.lists.map(item => ui.listDrafts.get(item.id) ?? item),
			...[...ui.listDrafts.values()].filter(item => !item.id)].filter(item => !item.remove);
		const unnamed = lists.find(item => !item.id && !item.name.trim());
		const options = [...(unnamed ? [] : [['new', 'Новый список']]), ...lists.map(item => [item.id || item.key, item.name.trim() || 'Без названия'])];
		if (!options.some(([id]) => id === state.list))
			state.list = options[0][0];
		const [, select] = control('Список', options, state.list, value => { state.list = value; }, false, 'dx-capture-list');
		select.setAttribute('aria-label', 'Добавить в список');
		add = ui.action('capture_add', 'Добавить', addSelected, false, 'Проверяем…', { icon: 'plus', variant: 'primary', className: 'dx-capture-add' });
		if (checking)
			add.setPending(true);
		footer.replaceChildren(E('span', { class: 'dx-label' }, 'Выбрано ' + state.selected.size), select, add);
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
		title.hidden = idle;
		error.hidden = !state.error;
		error.textContent = state.error;
		updateStatus();
		// One device leaves nothing to choose, but without a name it is hard to recognize.
		const owners = activeMacs();
		source.hidden = state.macs.length < 2 || !owners.length || (owners.length === 1 && !unnamed(owners[0]));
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
			const { element, sync, show } = rows.get(group.base);
			if (!element.parentElement)
				list.append(element);
			sync();
			const names = visibleHosts(group), routes = visibleRoutes(group);
			show(!(!names.length || (state.filter !== 'all' && routeFilter(routes) !== state.filter) ||
				(!!state.search && ![...names, group.base].some(host => host.includes(state.search)))));
		}
		const count = filter => groups.filter(group => routeFilter(visibleRoutes(group)) === filter).length;
		const direct = count('direct'), vpn = count('vpn'), other = count('other');
		const mixed = groups.every(group => routeFilter(visibleRoutes(group)) !== 'other' || routesLabel(visibleRoutes(group)) === 'Разные маршруты');
		filters.hidden = !all.length;
		const filterKey = JSON.stringify([state.filter, groups.length, direct, vpn, other, mixed]);
		if (filterKey !== filtersKey) {
			filtersKey = filterKey;
			const focus = filters.contains(document.activeElement) && document.activeElement.dataset.dxAction;
			const buttons = segments('Маршрут', [['all', 'Все ' + groups.length], ['direct', 'Напрямую ' + direct], ['vpn', 'Через VPN ' + vpn],
				...(other || state.filter === 'other' ? [['other', (mixed ? 'Разные ' : 'Другие ') + other]] : [])],
				state.filter, value => { state.filter = value; animated(update); }, { key: 'capture_', disabled: () => false });
			if (!filters.contains(search))
				filters.append(E('span'), search);
			filters.firstElementChild.replaceWith(buttons);
			if (focus)
				filters.querySelector(`[data-dx-action="${focus}"]`)?.focus({ preventScroll: true });
		}
		search.hidden = groups.length <= searchFrom && !state.search;
		const visible = groups.some(group => !rows.get(group.base).element.hidden);
		const message = idle || visible ? '' : all.length ? (groups.length ? 'Совпадений нет' : 'У этого устройства новых соединений не было') : state.phase === 'done' ?
			'Новых соединений не было. Закрой приложение полностью, начни сбор и открой его снова' :
			['running', 'stopping'].includes(state.phase) ? 'Ждем домены…' : '';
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
	ui.captureSection = () => {
		if (!card) {
			card = section('Сбор доменов', [status, error, picker, note, source, filters, list, empty, advice, footer]);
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
		openTab('#sites', () => card, 'start', () => {
			document.getElementById('dx-capture-run')?.focus({ preventScroll: true });
			// The card is low on the page and often stays below the middle of the screen.
			// Only the color changes, so this also stays with reduced motion.
			const glow = { borderColor: 'var(--switch-on)' };
			card.querySelector('.dx-card').animate([{}, { ...glow, offset: .2 }, { ...glow, offset: .6 }, {}], { duration: 2200, easing: 'ease-in-out' });
		});
	};
}

return baseclass.extend({ bindCapture });
