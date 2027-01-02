'use strict';
'require baseclass';
'require rpc';

function declareRpc(method, params) {
	return rpc.declare({ object: 'luci.doxfie', method, params, reject: true });
}

const overview = declareRpc('overview', ['support_only']);
const pingNode = declareRpc('ping', ['id']);
const applyRoutes = declareRpc('apply_routes', ['profile', 'expected_shared', 'preferences']);
const manage = declareRpc('manage', ['action', 'data']);
const operation = declareRpc('operation');
const readLogs = declareRpc('logs', ['only_errors']);

// These checks usually take less than a second.
const firstRead = { geo_lookup: 200, list_check: 700 };

// The initial reply comes from the caller. Only subsequent operation replies carry an action to check.
async function pollOperation(reply, limit, { read = operation, action, progress, reconnect = false } = {}) {
	progress?.(reply);
	for (let attempt = 0; reply.state === 'running' && attempt < limit; attempt++) {
		await new Promise(resolve => window.setTimeout(resolve, attempt === 0 && firstRead[action] || 1000));
		try {
			reply = await read();
		} catch (error) {
			if (reconnect)
				continue;
			throw error;
		}
		if (action !== undefined && reply.action !== action)
			return { state: 'unknown' };
		progress?.(reply);
	}
	return reply;
}

const operationMessages = {
	dns_unavailable: 'Выбранный DNS-сервер не ответил. Настройки не изменены',
	dns_restored: 'Проверка не прошла. Прежний DNS возвращен',
	dns_restored_offline: 'Прежние настройки возвращены, но DNS не отвечает',
	dns_recovery_failed: 'Не удалось вернуть DNS. Проверь настройки HTTPS DNS Proxy',
	busy: 'На роутере уже выполняется операция',
	failed: 'Операция не завершилась',
	conflict: 'Настройки изменились. Обнови страницу перед повторной попыткой',
	invalid: 'Проверь выбранные параметры',
	geo_unavailable: 'Не удалось прочитать базы geo. Проверь геоданные и geoview в PassWall2',
	geo_invalid_code: 'Код не найден в установленной базе geo или не удалось прочитать категорию',
	list_restored: 'PassWall2 не запустился. Предыдущий список восстановлен',
	locked: 'Сервер закреплен замком. Сначала сними замок',
	invalid_url: 'Нужна ссылка подписки https://sub.doxfie.top/…',
	subscription_failed: 'Подписка не открылась или в ней нет серверов DoxfieVPN',
	subscription_device_limit: 'Достигнут лимит устройств. Освободи одно место в подписке и попробуй снова',
	preview_expired: 'Срок проверки ссылки истек. Проверь ее еще раз',
	shared_conflict: 'Автовыбор используется другими настройками PassWall2. Проверь маршруты',
	choose_shared: 'Автовыбор недоступен. Проверь подписку или выбери конкретный сервер',
	protection_failed: 'Защиту не удалось применить. Проверь firewall4 и dnsmasq-full',
	restart_failed: 'Настройки сохранены. Проверь перезапуск PassWall2',
	invalid_backup: 'Файл не похож на резервную копию PassWall2',
	preset_unavailable: 'Не удалось загрузить правила для сайтов и сервисов',
	preset_invalid: 'Формат правил для сайтов и сервисов не поддерживается',
	proxy_in_use: 'Прокси используется. Сначала убери его из указанных маршрутов',
	proxy_dns_failed: 'Не удалось разрешить адрес прокси',
	unknown: 'Не удалось подтвердить результат операции'
};

function fetchOverview() {
	return overview().then(data => typeof data?.configured === 'boolean' ? data : null, () => null);
}

async function send(action, payload, start, progress) {
	try {
		const initial = start ? await start() : await manage(action, payload);
		const reply = await pollOperation(initial, ['zapret_install', 'panel_update', 'panel_rollback', 'components_update'].includes(action) ? 840 : 190, {
			action, progress,
			reconnect: ['dns_change', 'panel_update', 'panel_rollback', 'zapret_install', 'components_update'].includes(action)
		});
		return reply.state === 'running' ? { state: 'unknown' } : reply;
	} catch {
		return { state: 'unknown' };
	}
}

return baseclass.extend({
	manage, send, overview, pollOperation, pingNode, operationMessages, readLogs, applyRoutes,
	fetchOverview
});
