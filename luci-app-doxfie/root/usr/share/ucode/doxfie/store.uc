'use strict';

import { popen } from 'fs';

function has_space(path, kib) {
	const df = popen('df -Pk ' + path + ' 2>/dev/null', 'r');
	const free = match(df?.read('all') ?? '', /\n\S+\s+[0-9]+\s+[0-9]+\s+([0-9]+)/)?.[1];
	df?.close();
	return free == null || +free >= kib;
}

const flash_full = () => !has_space('/etc', 256);

// libuci does not notice a failed write and replaces the configuration with a truncated copy.
function commit(ctx, config) {
	return !flash_full() && ctx.commit(config);
}

function explain(result) {
	return result?.state == 'failed' && !result.message && flash_full() ?
		{ ...result, message: 'На роутере закончилось место для настроек. Удали лишние пакеты или файлы и повтори' } : result;
}

export { has_space, commit, explain };
