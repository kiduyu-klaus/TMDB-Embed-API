// Admin panel logic (refactored into IIFE, no inline handlers)
(function(){
// Support hosting under a sub-path (e.g. /kiduyuTv_providers). The prefix is
// whatever directory the page itself was served from, so this works whether or
// not MOUNT_PATH is configured on the server.
// Support hosting under a sub-path (e.g. /kiduyuTv_providers). Strip a trailing
// slash and any page filename, but never strip a bare mount segment (e.g.
// "/kiduyuTv_providers" with no trailing slash is a valid page URL).
const BASE = window.location.pathname.replace(/\/+$/, '').replace(/\/[^/]*\.[^/]*$/, '');
const U = p => BASE + p;
let consoleLogCursor = 0;
let consoleLogsTimer = null;
let consoleLogsLoading = false;
let consoleLogsLoaded = false;
function formatConsoleLogEntry(entry){
	return `[${entry.timestamp}] [${String(entry.level || 'log').toUpperCase()}] ${entry.message}`;
}
async function refreshConsoleLogs(){
	const output = document.getElementById('consoleLogOutput');
	const status = document.getElementById('consoleLogStatus');
	if(!output || consoleLogsLoading) return;
	consoleLogsLoading = true;
	try {
		const response = await fetch(U(`/api/logs?since=${consoleLogCursor}`), { cache:'no-store' });
		if(response.status === 401){ location.replace(U('/?expired=1')); return; }
		if(!response.ok) throw new Error(`HTTP ${response.status}`);
		const data = await response.json();
		const additions = [];
		if(data.missedCount > 0){
			additions.push(`[${new Date().toISOString()}] [warning] ${data.missedCount} earlier log entr${data.missedCount === 1 ? 'y was' : 'ies were'} dropped from server memory.`);
		}
		for(const entry of data.entries || []){
			if(!entry || entry.message === undefined || entry.message === null) continue;
			additions.push(formatConsoleLogEntry(entry));
		}
		if(output.textContent === 'Waiting for logs...' || (additions.length && output.textContent === 'No console output captured yet.')) output.textContent = '';
		if(additions.length) output.append(document.createTextNode(`${additions.join('\n')}\n`));
		if(!consoleLogsLoaded && !data.totalEntries) output.textContent = 'No console output captured yet.';
		consoleLogsLoaded = true;
		consoleLogCursor = Number(data.cursor) || consoleLogCursor;
		output.scrollTop = output.scrollHeight;
		if(status){
			const captured = Number(data.totalEntries || 0).toLocaleString();
			const retained = Number(data.retainedEntries || 0).toLocaleString();
			const dropped = Number(data.droppedEntries || 0).toLocaleString();
			status.textContent = `${retained} retained / ${captured} captured; ${dropped} older entries dropped. Updated ${new Date().toLocaleTimeString()}.`;
		}
	} catch(error){
		if(status) status.textContent = `Log refresh failed: ${error.message}`;
	} finally {
		consoleLogsLoading = false;
	}
}
function startConsoleLogPolling(){
	if(consoleLogsTimer) return;
	refreshConsoleLogs();
	consoleLogsTimer = setInterval(()=>{
		if(document.visibilityState === 'visible') refreshConsoleLogs();
	}, 5000);
}
function stopConsoleLogPolling(){
	if(consoleLogsTimer){ clearInterval(consoleLogsTimer); consoleLogsTimer = null; }
}
// Downloads the console history as a .log file. Uses since=0 so the file holds
// the full retained server history rather than only the lines on screen.
async function saveConsoleLogsAsFile(){
	const status = document.getElementById('consoleLogStatus');
	const button = document.getElementById('saveConsoleLogsBtn');
	if(button) button.disabled = true;
	if(status) status.textContent = 'Collecting console logs…';
	try {
		const response = await fetch(U('/api/logs?since=0'), { cache:'no-store' });
		if(response.status === 401){ location.replace(U('/?expired=1')); return; }
		if(!response.ok) throw new Error(`HTTP ${response.status}`);
		const data = await response.json();
		const lines = [];
		if(data.missedCount > 0){
			lines.push(`[${new Date().toISOString()}] [WARNING] ${data.missedCount} earlier log entr${data.missedCount === 1 ? 'y was' : 'ies were'} dropped from server memory.`);
		}
		for(const entry of data.entries || []){
			if(!entry || entry.message === undefined || entry.message === null) continue;
			lines.push(formatConsoleLogEntry(entry));
		}
		const captured = Number(data.totalEntries || 0).toLocaleString();
		const retained = Number(data.retainedEntries || 0).toLocaleString();
		const dropped = Number(data.droppedEntries || 0).toLocaleString();
		const header = [
			'# tmdb-embed-api console logs',
			`# exported: ${new Date().toISOString()}`,
			`# entries: ${lines.length.toLocaleString()} of ${captured} captured (${retained} retained, ${dropped} dropped)`,
			''
		].join('\n');
		const body = lines.length ? `${lines.join('\n')}\n` : '# no console output captured yet.\n';
		const blob = new Blob([header + body], { type:'text/plain;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const filename = `tmdb-embed-api-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
		const link = document.createElement('a');
		link.href = url;
		link.download = filename;
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(()=>URL.revokeObjectURL(url), 1000);
		if(status) status.textContent = `Saved ${lines.length.toLocaleString()} log entr${lines.length === 1 ? 'y' : 'ies'} to ${filename}.`;
	} catch(error){
		if(status) status.textContent = `Log save failed: ${error.message}`;
	} finally {
		if(button) button.disabled = false;
	}
}
async function fetchConfig(){
	const r = await fetch(U('/api/config'));
	if(!r.ok) throw new Error('Failed to fetch config');
	return r.json();
}
async function fetchProviders(){
	const r = await fetch(U('/api/providers'));
	if(!r.ok) throw new Error('Failed to fetch providers');
	return r.json();
}

async function renderMovieboxSettings(settings = {}){
	const container = document.getElementById('movieboxSettingsControls');
	if(!container) return;
	container.replaceChildren();
	try {
		const response = await fetch(U('/api/providers/moviebox/settings'));
		if(!response.ok) throw new Error(`HTTP ${response.status}`);
		const data = await response.json();
		if(!data.success || !Array.isArray(data.layout)) throw new Error('Invalid settings response');
		settings = data.settings || settings;
		let grid = null;
		for(const item of data.layout){
			if(item.type === 'header'){
				grid = null;
				const heading = document.createElement('h2');
				heading.textContent = item.label;
				container.appendChild(heading);
			} else if(item.type === 'info'){
				grid = null;
				const info = document.createElement('p');
				info.className = 'hint';
				info.textContent = item.label;
				container.appendChild(info);
			} else if(item.type === 'toggle'){
				if(!grid){
					grid = document.createElement('div');
					grid.className = 'adv-flag-grid';
					container.appendChild(grid);
				}
				const label = document.createElement('label');
				label.className = 'adv-flag-item';
				const checkbox = document.createElement('input');
				checkbox.type = 'checkbox';
				checkbox.dataset.movieboxSetting = item.key;
				checkbox.checked = Object.prototype.hasOwnProperty.call(settings, item.key)
					? settings[item.key] === true
					: item.defaultValue === true;
				if(checkbox.checked) label.classList.add('on');
				const text = document.createElement('span');
				text.textContent = item.label;
				label.append(checkbox, text);
				if(item.description) label.title = item.description;
				grid.appendChild(label);
			}
		}
		const proxyEnabled = document.getElementById('movieboxProxyEnabled');
		const proxyLabel = document.getElementById('movieboxProxyEnabledLabel');
		const proxyLabelText = proxyLabel?.querySelector('.moviebox-proxy-toggle__label');
		if(proxyEnabled) {
			proxyEnabled.checked = settings.proxy_enabled === true;
			proxyLabel?.classList.toggle('on', proxyEnabled.checked);
			if(proxyLabelText) proxyLabelText.textContent = proxyEnabled.checked ? 'Proxy enabled' : 'Enable proxy';
		}
		const proxyStatus = document.getElementById('movieboxProxyStatus');
		try {
			const statusResponse = await fetch(U('/api/providers/moviebox/proxy-status'), { cache:'no-store' });
			const proxy = await statusResponse.json();
			if(!statusResponse.ok || !proxy.success) throw new Error(proxy.error || `HTTP ${statusResponse.status}`);
			renderPreferredProxyToggle('MovieBox', proxy.preferredProxyEnabled);
			if(proxyStatus) {
				proxyStatus.textContent = proxy.selectedProxy
					? `Selected: ${proxy.selectedProxy}`
					: proxy.listAvailable
						? `Proxy list is saved in utils. ${proxy.enabled ? 'A proxy will be selected on the next MovieBox request.' : 'Enable proxying to select one on the next MovieBox request.'}`
						: proxy.preferredProxyEnabled === false
							? 'Preferred proxy is disabled. Download the ProxyScrape JSON to provide fallback candidates.'
							: 'The preferred proxy will be checked first. Download the ProxyScrape JSON to provide fallback candidates.';
			}
		} catch(error) {
			if(proxyStatus) proxyStatus.textContent = `Unable to load proxy status: ${error.message}`;
		}
		const saveButton = document.getElementById('saveMovieboxSettingsBtn');
		if(saveButton) saveButton.disabled = false;
		if(!container._bound){
			container.addEventListener('change', event=>{
				if(event.target.matches('[data-moviebox-setting]')){
					event.target.closest('.adv-flag-item').classList.toggle('on', event.target.checked);
				}
			});
			container._bound = true;
		}
	} catch(error){
		const saveButton = document.getElementById('saveMovieboxSettingsBtn');
		if(saveButton) saveButton.disabled = true;
		container.textContent = `Unable to load MovieBox settings: ${error.message}`;
	}
}

async function renderVidfastProxySettings(enabled = false){
	const checkbox = document.getElementById('vidfastProxyEnabled');
	const label = document.getElementById('vidfastProxyEnabledLabel');
	const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
	const status = document.getElementById('vidfastProxyStatus');
	if(checkbox) {
		checkbox.checked = enabled === true;
		label?.classList.toggle('on', checkbox.checked);
		if(labelText) labelText.textContent = checkbox.checked ? 'Proxy enabled' : 'Enable proxy';
	}
	if(!status) return;
	try {
		const response = await fetch(U('/api/providers/vidfast/proxy-status'), { cache:'no-store' });
		const proxy = await response.json();
		if(!response.ok || !proxy.success) throw new Error(proxy.error || `HTTP ${response.status}`);
		renderPreferredProxyToggle('VidFast', proxy.preferredProxyEnabled);
		status.textContent = proxy.selectedProxy
			? `Selected: ${proxy.selectedProxy}`
			: proxy.listAvailable
				? `VidFast proxy list is saved in utils/vidfast-proxies.json. ${proxy.enabled ? 'A proxy will be selected on the next VidFast request.' : 'Enable proxying to select one on the next VidFast request.'}`
				: proxy.preferredProxyEnabled === false
					? 'Preferred proxy is disabled. Download the VidFast proxy list for fallback candidates.'
					: `Preferred proxy ${proxy.preferredProxy} will be checked first. Download the independent VidFast proxy list for fallback candidates.`;
	} catch(error) {
		status.textContent = `Unable to load VidFast proxy status: ${error.message}`;
	}
}

async function renderVidyProxySettings(enabled = false){
	const checkbox = document.getElementById('vidyProxyEnabled');
	const label = document.getElementById('vidyProxyEnabledLabel');
	const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
	const status = document.getElementById('vidyProxyStatus');
	if(checkbox) {
		checkbox.checked = enabled === true;
		label?.classList.toggle('on', checkbox.checked);
		if(labelText) labelText.textContent = checkbox.checked ? 'Proxy enabled' : 'Enable proxy';
	}
	if(!status) return;
	try {
		const response = await fetch(U('/api/providers/vidy/proxy-status'), { cache:'no-store' });
		const proxy = await response.json();
		if(!response.ok || !proxy.success) throw new Error(proxy.error || `HTTP ${response.status}`);
		renderPreferredProxyToggle('Vidy', proxy.preferredProxyEnabled);
		status.textContent = proxy.selectedProxy
			? `Selected: ${proxy.selectedProxy}`
			: proxy.listAvailable
				? `Shared list is saved in ${proxy.sharedList}. ${proxy.enabled ? 'A proxy will be selected on the next Vidy request.' : 'Enable proxying to select one on the next Vidy request.'}`
				: proxy.preferredProxyEnabled === false
					? 'Preferred proxy is disabled. Download the shared VidFast proxy list for fallback candidates.'
					: `Preferred proxy ${proxy.preferredProxy} will be checked first. Download the shared VidFast proxy list for fallback candidates.`;
	} catch(error) {
		status.textContent = `Unable to load Vidy proxy status: ${error.message}`;
	}
}

async function renderBingebangProxySettings(enabled = false){
	const checkbox = document.getElementById('bingebangProxyEnabled');
	const label = document.getElementById('bingebangProxyEnabledLabel');
	const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
	const status = document.getElementById('bingebangProxyStatus');
	if(checkbox) {
		checkbox.checked = enabled === true;
		label?.classList.toggle('on', checkbox.checked);
		if(labelText) labelText.textContent = checkbox.checked ? 'Proxy enabled' : 'Enable proxy';
	}
	if(!status) return;
	try {
		const response = await fetch(U('/api/providers/bingebang/proxy-status'), { cache:'no-store' });
		const proxy = await response.json();
		if(!response.ok || !proxy.success) throw new Error(proxy.error || `HTTP ${response.status}`);
		renderPreferredProxyToggle('BingeBang', proxy.preferredProxyEnabled);
		status.textContent = proxy.selectedProxy
			? `Selected: ${proxy.selectedProxy}`
			: proxy.listAvailable
				? `Shared list is saved in ${proxy.sharedList}. ${proxy.enabled ? 'A proxy will be selected on the next BingeBang request.' : 'Enable proxying to select one on the next BingeBang request.'}`
				: proxy.preferredProxyEnabled === false
					? 'Preferred proxy is disabled. Download the shared VidFast proxy list for fallback candidates.'
					: `Preferred proxy ${proxy.preferredProxy} will be checked first. Download the shared VidFast proxy list for fallback candidates.`;
	} catch(error) {
		status.textContent = `Unable to load BingeBang proxy status: ${error.message}`;
	}
}

async function renderSharedProviderProxySettings(provider, enabled = false){
	const slug = provider.toLowerCase();
	const checkbox = document.getElementById(`${slug}ProxyEnabled`);
	const label = document.getElementById(`${slug}ProxyEnabledLabel`);
	const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
	const status = document.getElementById(`${slug}ProxyStatus`);
	if(checkbox) {
		checkbox.checked = enabled === true;
		label?.classList.toggle('on', checkbox.checked);
		if(labelText) labelText.textContent = checkbox.checked ? 'Proxy enabled' : 'Enable proxy';
	}
	if(!status) return;
	try {
		const response = await fetch(U(`/api/providers/${slug}/proxy-status`), { cache:'no-store' });
		const proxy = await response.json();
		if(!response.ok || !proxy.success) throw new Error(proxy.error || `HTTP ${response.status}`);
		renderPreferredProxyToggle(provider, proxy.preferredProxyEnabled);
		status.textContent = proxy.selectedProxy
			? `Selected: ${proxy.selectedProxy}`
			: proxy.listAvailable
				? `Shared list is saved in ${proxy.sharedList}. ${proxy.enabled ? `A proxy will be selected on the next ${provider} request.` : `Enable proxying to select one on the next ${provider} request.`}`
				: proxy.preferredProxyEnabled === false
					? `Preferred proxy is disabled. Download the shared VidFast proxy list for fallback candidates.`
					: `Preferred proxy ${proxy.preferredProxy} will be checked first. Download the shared VidFast proxy list for fallback candidates.`;
	} catch(error) {
		status.textContent = `Unable to load ${provider} proxy status: ${error.message}`;
	}
}

async function renderVideasyProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Videasy', enabled);
}

async function renderVidloveProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Vidlove', enabled);
}

async function renderSuperstreamProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Superstream', enabled);
}

async function renderBowlerProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Bowler', enabled);
}

async function renderCinesrcProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Cinesrc', enabled);
}

async function renderBarbarianProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Barbarian', enabled);
}

async function renderFrameXTVProxySettings(enabled = false){
	return renderSharedProviderProxySettings('FrameXTV', enabled);
}

async function renderMinerProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Miner', enabled);
}

async function renderTitanProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Titan', enabled);
}

async function renderValkyrieProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Valkyrie', enabled);
}

async function renderVidrockProxySettings(enabled = false){
	return renderSharedProviderProxySettings('Vidrock', enabled);
}

function renderPreferredProxyToggle(provider, enabled = true){
	const slug = provider.toLowerCase();
	const checkbox = document.getElementById(`${slug}PreferredProxyEnabled`);
	const label = document.getElementById(`${slug}PreferredProxyEnabledLabel`);
	const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
	if(!checkbox) return;
	checkbox.checked = enabled !== false;
	label?.classList.toggle('on', checkbox.checked);
	if(labelText) labelText.textContent = checkbox.checked ? 'Use PREFERRED_PROXY first' : 'Skip PREFERRED_PROXY';
}

function installPreferredProxyToggles(){
	document.querySelectorAll('#panel-outbound .moviebox-proxy-card').forEach(card=>{
		const proxyCheckbox = card.querySelector('input[id$="ProxyEnabled"]');
		const sourceCopy = card.querySelector('.moviebox-proxy-card__source-copy');
		if(!proxyCheckbox || !sourceCopy) return;
		const slug = proxyCheckbox.id.replace(/ProxyEnabled$/, '');
		const checkbox = document.createElement('input');
		checkbox.id = `${slug}PreferredProxyEnabled`;
		checkbox.type = 'checkbox';
		checkbox.checked = true;
		const label = document.createElement('label');
		label.className = 'moviebox-proxy-toggle';
		label.id = `${slug}PreferredProxyEnabledLabel`;
		const track = document.createElement('span');
		track.className = 'moviebox-proxy-toggle__track';
		track.setAttribute('aria-hidden', 'true');
		const labelText = document.createElement('span');
		labelText.className = 'moviebox-proxy-toggle__label';
		labelText.textContent = 'Use PREFERRED_PROXY first';
		label.append(checkbox, track, labelText);
		label.style.marginTop = '14px';
		label.classList.add('on');
		checkbox.addEventListener('change', ()=>{
			label.classList.toggle('on', checkbox.checked);
			labelText.textContent = checkbox.checked ? 'Use PREFERRED_PROXY first' : 'Skip PREFERRED_PROXY';
		});
		sourceCopy.appendChild(label);
	});
}

function renderOutboundProxyOptions(settings = {}){
	const timer = document.getElementById('proxyAutoDownloadMinutes');
	if(timer) timer.value = String([0, 5, 10, 15].includes(Number(settings.proxyAutoDownloadMinutes)) ? Number(settings.proxyAutoDownloadMinutes) : 0);
}

async function saveOutboundProxyOptions(){
	const button = document.getElementById('saveOutboundProxyOptionsBtn');
	const status = document.getElementById('outboundProxyOptionsStatus');
	if(button) button.disabled = true;
	if(status) status.textContent = 'Saving Outbound options...';
	try {
		const minutes = Number(document.getElementById('proxyAutoDownloadMinutes')?.value || 0);
		const response = await fetch(U('/api/config'), {
			method:'POST',
			headers:{'Content-Type':'application/json'},
			body:JSON.stringify({ proxyAutoDownloadMinutes:minutes })
		});
		const data = await response.json();
		if(!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
		renderOutboundProxyOptions(data.merged || { proxyAutoDownloadMinutes:minutes });
		if(status) status.textContent = minutes ? `Saved. Both proxy lists will refresh now and every ${minutes} minutes.` : 'Saved. Automatic proxy-list refresh is off.';
	} catch(error) {
		if(status) status.textContent = `Save failed: ${error.message}`;
	} finally {
		if(button) button.disabled = false;
	}
}

async function downloadProviderProxyList(provider){
	const buttonId = provider === 'MovieBox' ? 'downloadMovieboxProxyListBtn'
		: provider === 'Vidy' ? 'downloadVidyProxyListBtn'
			: provider === 'BingeBang' ? 'downloadBingebangProxyListBtn'
				: provider === 'Videasy' ? 'downloadVideasyProxyListBtn'
					: provider === 'Vidlove' ? 'downloadVidloveProxyListBtn'
						: provider === 'Superstream' ? 'downloadSuperstreamProxyListBtn'
							: provider === 'VidFast' ? 'downloadVidfastProxyListBtn'
								: `download${provider}ProxyListBtn`;
	const button = document.getElementById(buttonId);
	const status = document.getElementById(`${provider.toLowerCase()}ProxyStatus`);
	if(button) button.disabled = true;
	if(status) status.textContent = `Downloading and saving the ${provider} ProxyScrape JSON...`;
	try {
		const response = await fetch(U(`/api/providers/${provider.toLowerCase()}/proxies`), { method:'POST', cache:'no-store' });
		const data = await response.json();
		if(!response.ok || !data.success) {
			throw new Error(data.error || `HTTP ${response.status}`);
		}
		if(status) status.textContent = `Saved ${data.count} proxies to ${data.file} (${data.usableCount} eligible for probing).`;
	} catch(error){
		if(status) status.textContent = `${provider} proxy-list download failed: ${error.message}`;
	} finally {
		if(button) button.disabled = false;
	}
}

async function downloadMovieboxProxyList(){
	return downloadProviderProxyList('MovieBox');
}

async function downloadVidfastProxyList(){
	return downloadProviderProxyList('VidFast');
}

async function downloadVidyProxyList(){
	return downloadProviderProxyList('Vidy');
}

async function downloadBingebangProxyList(){
	return downloadProviderProxyList('BingeBang');
}

async function downloadVideasyProxyList(){
	return downloadProviderProxyList('Videasy');
}

async function downloadVidloveProxyList(){
	return downloadProviderProxyList('Vidlove');
}

async function downloadSuperstreamProxyList(){
	return downloadProviderProxyList('Superstream');
}

async function downloadVidrockProxyList(){
	return downloadProviderProxyList('Vidrock');
}

async function saveMovieboxProxySettings(){
	const button = document.getElementById('saveMovieboxProxySettingsBtn');
	const status = document.getElementById('movieboxProxySettingsStatus');
	if(button) button.disabled = true;
	if(status) status.textContent = 'Saving...';
	try {
		const response = await fetch(U('/api/providers/moviebox/settings'), {
			method:'POST',
			headers:{'Content-Type':'application/json'},
			body:JSON.stringify({
				settings:{ proxy_enabled:document.getElementById('movieboxProxyEnabled').checked },
				usePreferredProxy:document.getElementById('movieboxPreferredProxyEnabled').checked
			})
		});
		const data = await response.json();
		if(!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
		await renderMovieboxSettings(data.settings);
		await reloadLiveOnly();
		if(status) status.textContent = 'MovieBox connection saved to user-config.json and .env';
	} catch(error) {
		if(status) status.textContent = `Save failed: ${error.message}`;
	} finally {
		if(button) button.disabled = false;
	}
}

async function saveVidfastProxySettings(){
	const button = document.getElementById('saveVidfastProxySettingsBtn');
	const status = document.getElementById('vidfastProxySettingsStatus');
	if(button) button.disabled = true;
	if(status) status.textContent = 'Saving...';
	try {
		const enabled = document.getElementById('vidfastProxyEnabled').checked;
		const usePreferredProxy = document.getElementById('vidfastPreferredProxyEnabled').checked;
		const response = await fetch(U('/api/providers/vidfast/proxy-settings'), {
			method:'POST',
			headers:{'Content-Type':'application/json'},
			body:JSON.stringify({ enabled, usePreferredProxy })
		});
		const data = await response.json();
		if(!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
		await renderVidfastProxySettings(data.enabled);
		await reloadLiveOnly();
		if(status) status.textContent = 'VidFast connection saved to user-config.json';
	} catch(error) {
		if(status) status.textContent = `Save failed: ${error.message}`;
	} finally {
		if(button) button.disabled = false;
	}
}

async function saveVidyProxySettings(){
	const button = document.getElementById('saveVidyProxySettingsBtn');
	const status = document.getElementById('vidyProxySettingsStatus');
	if(button) button.disabled = true;
	if(status) status.textContent = 'Saving...';
	try {
		const enabled = document.getElementById('vidyProxyEnabled').checked;
		const usePreferredProxy = document.getElementById('vidyPreferredProxyEnabled').checked;
		const response = await fetch(U('/api/providers/vidy/proxy-settings'), {
			method:'POST',
			headers:{'Content-Type':'application/json'},
			body:JSON.stringify({ enabled, usePreferredProxy })
		});
		const data = await response.json();
		if(!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
		await renderVidyProxySettings(data.enabled);
		await reloadLiveOnly();
		if(status) status.textContent = 'Vidy connection saved to user-config.json';
	} catch(error) {
		if(status) status.textContent = `Save failed: ${error.message}`;
	} finally {
		if(button) button.disabled = false;
	}
}

async function saveBingebangProxySettings(){
	const button = document.getElementById('saveBingebangProxySettingsBtn');
	const status = document.getElementById('bingebangProxySettingsStatus');
	if(button) button.disabled = true;
	if(status) status.textContent = 'Saving...';
	try {
		const enabled = document.getElementById('bingebangProxyEnabled').checked;
		const usePreferredProxy = document.getElementById('bingebangPreferredProxyEnabled').checked;
		const response = await fetch(U('/api/providers/bingebang/proxy-settings'), {
			method:'POST',
			headers:{'Content-Type':'application/json'},
			body:JSON.stringify({ enabled, usePreferredProxy })
		});
		const data = await response.json();
		if(!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
		await renderBingebangProxySettings(data.enabled);
		await reloadLiveOnly();
		if(status) status.textContent = 'BingeBang connection saved to user-config.json';
	} catch(error) {
		if(status) status.textContent = `Save failed: ${error.message}`;
	} finally {
		if(button) button.disabled = false;
	}
}

async function saveSharedProviderProxySettings(provider){
	const slug = provider.toLowerCase();
	const button = document.getElementById(`save${provider}ProxySettingsBtn`);
	const status = document.getElementById(`${slug}ProxySettingsStatus`);
	if(button) button.disabled = true;
	if(status) status.textContent = 'Saving...';
	try {
		const enabled = document.getElementById(`${slug}ProxyEnabled`).checked;
		const usePreferredProxy = document.getElementById(`${slug}PreferredProxyEnabled`).checked;
		const response = await fetch(U(`/api/providers/${slug}/proxy-settings`), {
			method:'POST',
			headers:{'Content-Type':'application/json'},
			body:JSON.stringify({ enabled, usePreferredProxy })
		});
		const data = await response.json();
		if(!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
		await renderSharedProviderProxySettings(provider, data.enabled);
		await reloadLiveOnly();
		if(status) status.textContent = `${provider} connection saved to user-config.json`;
	} catch(error) {
		if(status) status.textContent = `Save failed: ${error.message}`;
	} finally {
		if(button) button.disabled = false;
	}
}

async function saveVideasyProxySettings(){
	return saveSharedProviderProxySettings('Videasy');
}

async function saveVidloveProxySettings(){
	return saveSharedProviderProxySettings('Vidlove');
}

async function saveSuperstreamProxySettings(){
	return saveSharedProviderProxySettings('Superstream');
}

async function saveBowlerProxySettings(){ return saveSharedProviderProxySettings('Bowler'); }
async function saveCinesrcProxySettings(){ return saveSharedProviderProxySettings('Cinesrc'); }
async function saveBarbarianProxySettings(){ return saveSharedProviderProxySettings('Barbarian'); }
async function saveFrameXTVProxySettings(){ return saveSharedProviderProxySettings('FrameXTV'); }
async function saveMinerProxySettings(){ return saveSharedProviderProxySettings('Miner'); }
async function saveTitanProxySettings(){ return saveSharedProviderProxySettings('Titan'); }
async function saveValkyrieProxySettings(){ return saveSharedProviderProxySettings('Valkyrie'); }
async function saveVidrockProxySettings(){ return saveSharedProviderProxySettings('Vidrock'); }

async function saveMovieboxSettings(){
	const button = document.getElementById('saveMovieboxSettingsBtn');
	const status = document.getElementById('movieboxSettingsStatus');
	if(button) button.disabled = true;
	if(status) status.textContent = 'Saving...';
	const settings = {};
	document.querySelectorAll('[data-moviebox-setting]').forEach(input=>{
		settings[input.dataset.movieboxSetting] = input.checked;
	});
	try {
		const response = await fetch(U('/api/providers/moviebox/settings'), {
			method:'POST',
			headers:{'Content-Type':'application/json'},
			body:JSON.stringify({ settings })
		});
		const data = await response.json();
		if(!response.ok || !data.success) throw new Error(data.error || `HTTP ${response.status}`);
		await renderMovieboxSettings(data.settings || settings);
		await reloadLiveOnly();
		if(status) status.textContent = 'Saved to .env and user-config.json';
	} catch(error){
		if(status) status.textContent = `Save failed: ${error.message}`;
	} finally {
		if(button) button.disabled = false;
	}
}

function setFebboxCookies(cookiesArray){
	const listEl = document.getElementById('febboxCookieList');
	const hidden = document.querySelector('input[name="febboxCookiesHidden"]');
	if(!listEl || !hidden) return;
	const arr = Array.isArray(cookiesArray)? cookiesArray.filter(c=>c && typeof c==='string') : [];
	hidden.value = arr.join(',');
	listEl.innerHTML = arr.length? arr.map((c,i)=>`<div class="cookie-item" data-idx="${i}"><code>${c}</code><button type="button" class="remove" title="Remove" data-action="rm" data-idx="${i}">✕</button></div>`).join('') : '<div class="empty">No cookies added</div>';
}
function addFebboxCookie(){
	const input = document.getElementById('febboxCookieInput');
	const val = (input.value||'').trim();
	if(!val) return;
	const hidden = document.querySelector('input[name="febboxCookiesHidden"]');
	const existing = hidden.value? hidden.value.split(',').filter(Boolean):[];
	if(existing.includes(val)) { input.value=''; return; }
	existing.push(val);
	setFebboxCookies(existing);
	input.value='';
	validate();
}
function removeFebboxCookie(idx){
	const hidden = document.querySelector('input[name="febboxCookiesHidden"]');
	const existing = hidden.value? hidden.value.split(',').filter(Boolean):[];
	const next = existing.filter((_,i)=> i!=idx);
	setFebboxCookies(next);
	validate();
}
document.addEventListener('click', (e)=>{
	const btn = e.target.closest('#addFebboxCookieBtn');
	if(btn){ addFebboxCookie(); }
	const rm = e.target.closest('.cookie-item button.remove');
	if(rm){ const idx = rm.dataset.idx; removeFebboxCookie(idx); }
});
document.addEventListener('keydown',(e)=>{ if(e.key==='Enter' && e.target.id==='febboxCookieInput'){ e.preventDefault(); addFebboxCookie(); }});

// TMDB multi-key management
function setTmdbKeys(keys){
	const listEl = document.getElementById('tmdbKeyList');
	const hidden = document.querySelector('input[name="tmdbApiKeysHidden"]');
	if(!listEl || !hidden) return;
	const arr = Array.isArray(keys)? keys.filter(k=>k && typeof k==='string') : [];
	hidden.value = arr.join(',');
	listEl.innerHTML = arr.length? arr.map((k,i)=>`<div class="key-item" data-idx="${i}"><code>${k}</code><button type="button" class="remove" data-action="rm-tmdb" data-idx="${i}" title="Remove">✕</button></div>`).join('') : '<div class="empty">No TMDB keys</div>';
}
function addTmdbKey(){
	const input = document.getElementById('tmdbKeyInput');
	const val = (input.value||'').trim();
	if(!val) return;
	const hidden = document.querySelector('input[name="tmdbApiKeysHidden"]');
	const existing = hidden.value? hidden.value.split(',').filter(Boolean):[];
	if(existing.includes(val)) { input.value=''; return; }
	existing.push(val);
	setTmdbKeys(existing);
	input.value='';
	validate();
}
function removeTmdbKey(idx){
	const hidden = document.querySelector('input[name="tmdbApiKeysHidden"]');
	const existing = hidden.value? hidden.value.split(',').filter(Boolean):[];
	setTmdbKeys(existing.filter((_,i)=> i!=idx));
	validate();
}
document.addEventListener('click',(e)=>{
	if(e.target.closest('#addTmdbKeyBtn')) addTmdbKey();
	const rm = e.target.closest('.key-item button.remove');
	if(rm){ removeTmdbKey(rm.dataset.idx); }
});
document.addEventListener('keydown',(e)=>{ if(e.key==='Enter' && e.target.id==='tmdbKeyInput'){ e.preventDefault(); addTmdbKey(); }});

// --- Stream API token ---
const REDACTED_TOKEN = '(set — admin session required)';
	function currentStreamTokenHash(){
		const display = document.getElementById('streamTokenDisplay');
		const value = (display && display.value || '').trim();
		// The server redacts the hash for non-admins; never treat the redaction marker as a real token
		return /^[0-9a-f]{64}$/.test(value) ? value : null;
	}
	let providerTestName = '';
	let providerTestCaps = null;
	let providerTestDefaultId = '550';
	let providerTestIdTouched = false;
	let providerTestType = '';
	const PROVIDER_TEST_DEFAULTS = { movie:'550', series:'1622', 'anime-movie':'372058', 'anime-tv':'1429' };
	const PROVIDER_TEST_TYPE_LABELS = { movie:'Movie', series:'TV show', 'anime-movie':'Anime movie', 'anime-tv':'Anime TV show' };
	function closeProviderTestDialog(){
		const modal = document.getElementById('providerTestModal');
		if(modal){ modal.classList.remove('show'); modal.setAttribute('aria-hidden','true'); }
		providerTestName = '';
		providerTestCaps = null;
		providerTestIdTouched = false;
		providerTestType = '';
	}
	// The category vocabulary changed with the Provider Map. The legacy map
	// used 'MoviesTv'/'Anime'; the new map uses 'Movies'/'Tv'/'movies_tv'/'Anime'.
	// A backend that has not been updated yet reports the legacy 'MoviesTv'
	// category, which matches neither 'Movies' nor 'Tv' - that left the test
	// buttons disabled. Accept both vocabularies here.
	function normalizeTestCategories(serves){
		const raw = (Array.isArray(serves) ? serves : [serves])
			.filter(v => v !== null && v !== undefined && v !== '')
			.map(v => String(v).trim().toLowerCase());
		const has = function(){ for(let i=0;i<arguments.length;i++){ if(raw.indexOf(arguments[i])!==-1) return true; } return false; };
		// 'MoviesTv' and 'movies_tv' both mean "answers movies and series".
		const both = has('moviestv','movies_tv');
		return {
			unknown: raw.length === 0,
			movie: has('movies') || both,
			tv: has('tv') || both,
			anime: has('anime')
		};
	}
	// The tests a provider supports follow the map exactly:
	//   Movies    -> movie test only
	//   Tv        -> series test only
	//   movies_tv -> movie test and series test
	//   Anime     -> anime test, as an anime movie and as an anime series
	// A provider with several categories gets one button per applicable test.
	function providerTestOptions(caps){
		const options = [];
		if(caps.movie) options.push('movie');
		if(caps.tv) options.push('series');
		if(caps.anime) options.push('anime-movie','anime-tv');
		return options;
	}
	function providerTestDefaultIdFor(type){
		return PROVIDER_TEST_DEFAULTS[type] || PROVIDER_TEST_DEFAULTS.movie;
	}
	function providerTestPath(testType, providerName, tmdbId){
		const enc = encodeURIComponent(providerName);
		const id = encodeURIComponent(String(tmdbId || '').trim());
		switch(testType){
			case 'movie': return `/api/streams/${enc}/movie/${id}`;
			case 'series': return `/api/streams/${enc}/series/${id}?season=1&episode=1`;
			case 'anime-movie': return `/api/streams/${enc}/anime/${id}`;
			case 'anime-tv': return `/api/streams/${enc}/anime/${id}?season=1&episode=1`;
			default: return null;
		}
	}
	function pickProviderTestDefaultId(caps){
		const options = providerTestOptions(caps);
		return options.length ? providerTestDefaultIdFor(options[0]) : PROVIDER_TEST_DEFAULTS.movie;
	}
	function providerTestIdHint(caps){
		const options = providerTestOptions(caps);
		const parts = options.map(type=>`${PROVIDER_TEST_TYPE_LABELS[type]} ${providerTestDefaultIdFor(type)}`);
		const tvNote = options.some(type=>type === 'series' || type === 'anime-tv') ? 'TV tests use season 1, episode 1. ' : '';
		return parts.length
			? `${tvNote}Defaults: ${parts.join(', ')}. Type an ID to override.`
			: 'Enter a TMDB ID.';
	}
	function populateProviderTestTypes(caps){
		const select = document.getElementById('providerTestMediaType');
		const options = providerTestOptions(caps);
		if(!select) return options[0] || '';
		select.innerHTML = '';
		options.forEach(type=>{
			const option = document.createElement('option');
			option.value = type;
			option.textContent = PROVIDER_TEST_TYPE_LABELS[type] || type;
			select.appendChild(option);
		});
		const label = select.closest('.provider-test-type');
		if(label) label.hidden = options.length <= 1;
		select.value = options[0] || '';
		return select.value;
	}
	// The test buttons are rendered from the plan, so the modal only ever
	// offers the tests the provider actually supports. They live in the
	// modal's own .modal-actions row, which works with both the current
	// config.html and an older one that ships two fixed buttons.
	function providerTestActions(){
		const modal = document.getElementById('providerTestModal');
		if(!modal) return null;
		return modal.querySelector('.modal-actions');
	}
	function renderProviderTestButtons(){
		const box = providerTestActions();
		if(!box) return;
		// Drop the button from the previous provider.
		Array.prototype.forEach.call(box.querySelectorAll('[data-test]'), b => b.remove());
		// The fixed buttons from an older config.html are replaced by the planned one.
		['testProviderMovieBtn','testProviderTvBtn'].forEach(id=>{
			const b = document.getElementById(id);
			if(b){ b.style.display = 'none'; b.removeAttribute('data-test'); }
		});
		if(!providerTestType) return;
		const cancel = document.getElementById('cancelProviderTestBtn');
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'btn btn-outline-primary provider-test-action';
		btn.setAttribute('data-test', providerTestType);
		btn.textContent = `Test ${PROVIDER_TEST_TYPE_LABELS[providerTestType] || providerTestType}`;
		if(cancel && cancel.parentNode === box) box.insertBefore(btn, cancel);
		else box.appendChild(btn);
	}
	function openProviderTestDialog(providerName, serves){
		const modal = document.getElementById('providerTestModal');
		const title = document.getElementById('providerTestTitle');
		const text = modal ? modal.querySelector('.modal-text') : null;
		if(!modal) return;
		const caps = normalizeTestCategories(serves);
		// An empty list means "unknown" - the provider is not in the map (or
		// the map could not be read). Offer both tests instead of opening a
		// modal with nothing to click.
		const effective = caps.unknown ? { movie:true, tv:true, anime:false } : caps;
		providerTestCaps = effective;
		providerTestType = populateProviderTestTypes(effective);
		providerTestDefaultId = providerTestDefaultIdFor(providerTestType) || pickProviderTestDefaultId(effective);
		providerTestIdTouched = false;
		providerTestName = providerName;
		const idInput = document.getElementById('providerTestTmdbId');
		if(idInput){
			idInput.value = providerTestDefaultId;
			idInput.setAttribute('aria-invalid','false');
		}
		const hint = document.getElementById('providerTestTmdbHint');
		if(hint) hint.textContent = providerTestIdHint(effective);
		if(title) title.textContent = `Test ${providerName}`;
		if(text){
			const categories = (Array.isArray(serves) ? serves : [serves]).filter(Boolean);
			text.textContent = categories.length
				? `Mapped to ${categories.join(' + ')}. The request opens in a new tab using the configured stream token.`
				: 'The request opens in a new tab using the configured stream token.';
		}
		renderProviderTestButtons();
		modal.classList.add('show');
		modal.setAttribute('aria-hidden','false');
	}
	document.addEventListener('input',(e)=>{
		if(e.target.id !== 'providerTestTmdbId' || !providerTestName) return;
		const digits = e.target.value.replace(/[^\d]/g,'');
		if(digits !== e.target.value) e.target.value = digits;
		e.target.setAttribute('aria-invalid','false');
		providerTestIdTouched = true;
		const hint = document.getElementById('providerTestTmdbHint');
		if(hint && providerTestCaps) hint.textContent = providerTestIdHint(providerTestCaps);
		renderProviderTestButtons();
	});
	document.addEventListener('change',(e)=>{
		if(e.target.id !== 'providerTestMediaType' || !providerTestName) return;
		providerTestType = e.target.value;
		if(!providerTestIdTouched){
			providerTestDefaultId = providerTestDefaultIdFor(providerTestType);
			const input = document.getElementById('providerTestTmdbId');
			if(input) input.value = providerTestDefaultId;
		}
		renderProviderTestButtons();
	});
	// If the browser blocks the popup (common on mobile), the user still needs
	// a way to reach the test. Show a tappable link to the exact same URL.
	let providerTestFallbackTimer = null;
	function showProviderTestFallback(href){
		let toast = document.getElementById('providerTestFallback');
		if(!toast){
			toast = document.createElement('div');
			toast.id = 'providerTestFallback';
			toast.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:110px;z-index:300;display:flex;align-items:center;gap:12px;padding:10px 14px;border:1px solid var(--border,#333);border-radius:8px;background:var(--bg-alt,#1b2430);color:var(--text,#fff);font-size:.75rem;letter-spacing:.3px;box-shadow:0 8px 22px rgba(0,0,0,.45)';
			const link = document.createElement('a');
			link.id = 'providerTestFallbackLink';
			link.target = '_blank';
			link.rel = 'noopener noreferrer';
			link.style.cssText = 'color:var(--primary,#5aa9ff);font-weight:700;text-decoration:none;white-space:nowrap';
			link.textContent = 'Open the test link';
			toast.appendChild(document.createTextNode('No new tab opened — '));
			toast.appendChild(link);
			document.body.appendChild(toast);
		}
		const link = toast.querySelector('#providerTestFallbackLink');
		if(link) link.href = href;
		toast.style.display = 'flex';
		if(providerTestFallbackTimer) clearTimeout(providerTestFallbackTimer);
		providerTestFallbackTimer = setTimeout(function(){ toast.style.display = 'none'; }, 15000);
	}
	function openProviderTestUrl(testId){
		if(!providerTestName) return;
		const type = testId || providerTestType;
		if(!type) return;
		const idInput = document.getElementById('providerTestTmdbId');
		const useDefault = !providerTestIdTouched;
		const tmdbId = useDefault
			? providerTestDefaultIdFor(type)
			: (idInput ? idInput.value.trim() : providerTestDefaultId);
		if(useDefault && idInput) idInput.value = tmdbId;
		if(!/^\d+$/.test(tmdbId)){
			if(idInput){
				idInput.setAttribute('aria-invalid','true');
				idInput.focus();
			}
			const hint = document.getElementById('providerTestTmdbHint');
			if(hint) hint.textContent = 'Enter a numeric TMDB ID before running the test.';
			return;
		}
		const path = providerTestPath(type, providerTestName, tmdbId);
		if(!path) return;
		const url = new URL(U(path), window.location.origin);
		const token = currentStreamTokenHash();
		if(token) url.searchParams.set('token', token);
		closeProviderTestDialog();
		// Open in a new tab. window.open returns null when the popup was
		// blocked, which is the only way to tell on a browser that always
		// returns null for a noopener window.
		let win = null;
		try { win = window.open(url.href, '_blank'); } catch (err) { win = null; }
		if(win){ try { win.opener = null; } catch (err) { /* best effort */ } }
		else showProviderTestFallback(url.href);
	}
	document.addEventListener('click',(e)=>{
		const action = e.target.closest('[data-test]');
		if(action){ openProviderTestUrl(action.getAttribute('data-test')); return; }
		if(e.target.closest('#cancelProviderTestBtn') || e.target.closest('#providerTestModal .modal-backdrop')) closeProviderTestDialog();
	});
	document.addEventListener('keydown',(e)=>{ if(e.key === 'Escape') closeProviderTestDialog(); });
	function renderStreamToken(hash){
	const display = document.getElementById('streamTokenDisplay');
	const example = document.getElementById('streamTokenExample');
	const state = document.getElementById('streamTokenState');
	const copyBtn = document.getElementById('copyStreamTokenBtn');
	const disableBtn = document.getElementById('disableStreamTokenBtn');
	const has = typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash);
	if (display) display.value = typeof hash === 'string' ? hash : '';
	if (example) example.textContent = has ? `?token=${hash}` : '?token=...';
	if (state) state.textContent = has
		? 'Stream endpoints require this token via ?token=.'
		: 'Stream endpoints are currently open — no token required.';
	if (copyBtn) copyBtn.disabled = !has;
	if (disableBtn) disableBtn.disabled = !has;
}
async function updateStreamToken(){
	const input = document.getElementById('streamTokenInput');
	if (!input) return;
	const password = (input.value || '').trim();
	if (!password) { setStatus('Enter a token password first', true); return; }
	if (!/^[A-Za-z0-9]{8,64}$/.test(password)) {
		setStatus('Token password must be 8-64 letters or numbers only', true);
		return;
	}
	const btn = document.getElementById('updateStreamTokenBtn');
	if (btn) btn.disabled = true;
	try {
		const r = await fetch(U('/api/stream-token'), {
			method:'POST',
			headers:{'Content-Type':'application/json'},
			body:JSON.stringify({ password })
		});
		const js = await r.json();
		if (!r.ok || !js.success) throw new Error(js.message || js.error || 'Update failed');
		renderStreamToken(js.streamTokenHash);
		input.value = '';
		setStatus('Token updated ✔');
	} catch(e){ setStatus(e.message, true); }
	finally { if (btn) btn.disabled = false; }
}
async function disableStreamToken(){
	const btn = document.getElementById('disableStreamTokenBtn');
	if (btn) btn.disabled = true;
	try {
		const r = await fetch(U('/api/stream-token'), { method:'DELETE' });
		const js = await r.json();
		if (!r.ok || !js.success) throw new Error(js.error || 'Disable failed');
		renderStreamToken(null);
		setStatus('Stream auth disabled');
	} catch(e){
		setStatus(e.message, true);
		// Re-render from the current value so the buttons reflect real state
		renderStreamToken(currentStreamTokenHash());
	}
}
async function copyStreamToken(){
	const hash = currentStreamTokenHash();
	if (!hash) { setStatus('No token set', true); return; }
	try {
		await navigator.clipboard.writeText(hash);
		setStatus('Token copied ✔');
	} catch(e){
		// Clipboard API needs a secure context; fall back to selecting the text
		const display = document.getElementById('streamTokenDisplay');
		if (display) { display.select(); display.setSelectionRange(0, display.value.length); }
		setStatus('Press Ctrl+C to copy the selected token', true);
	}
}
document.addEventListener('click',(e)=>{
	if (e.target.closest('#updateStreamTokenBtn')) updateStreamToken();
	if (e.target.closest('#copyStreamTokenBtn')) copyStreamToken();
	if (e.target.closest('#disableStreamTokenBtn')) disableStreamToken();
	if (e.target.closest('#saveProviderCheckSeriesBtn')) saveProviderCheckSeries();
});
document.addEventListener('change',(e)=>{
	if (e.target.id === 'providerCheckType') applyProviderCheckMode();
	if (e.target.id === 'hideDisabledStatusProviders') applyStatusProviderFilter();
});
document.addEventListener('keydown',(e)=>{ if(e.key==='Enter' && e.target.id==='streamTokenInput'){ e.preventDefault(); updateStreamToken(); }});

function fillForm(data){
	const merged = data.merged || {};
	const override = data.override || {};
	renderOutboundProxyOptions(merged);
	renderMovieboxSettings(merged.movieboxSettings || {});
	renderVidfastProxySettings(merged.vidfastProxyEnabled === true);
	renderVidyProxySettings(merged.vidyProxyEnabled === true);
	renderBingebangProxySettings(merged.bingebangProxyEnabled === true);
	renderVideasyProxySettings(merged.videasyProxyEnabled === true);
	renderVidloveProxySettings(merged.vidloveProxyEnabled === true);
	renderSuperstreamProxySettings(merged.superstreamProxyEnabled === true);
	renderBowlerProxySettings(merged.bowlerProxyEnabled === true);
	renderCinesrcProxySettings(merged.cinesrcProxyEnabled === true);
	renderBarbarianProxySettings(merged.barbarianProxyEnabled === true);
	renderFrameXTVProxySettings(merged.framextvProxyEnabled === true);
	renderMinerProxySettings(merged.minerProxyEnabled === true);
	renderTitanProxySettings(merged.titanProxyEnabled === true);
	renderValkyrieProxySettings(merged.valkyrieProxyEnabled === true);
	renderVidrockProxySettings(merged.vidrockProxyEnabled === true);
	const f = document.getElementById('cfgForm');
	const fields = ['port'];
	fields.forEach(k=>{ if(!f.elements[k]) return; const ov = override[k]; f.elements[k].value = ov !== undefined ? ov : (merged[k]||''); });
	if (f.elements['defaultRegion']) {
		const val = override.defaultRegion !== undefined ? override.defaultRegion : (merged.defaultRegion || '');
		f.elements['defaultRegion'].value = val || '';
	}
	f.elements['defaultProviders'].value = (override.defaultProviders || merged.defaultProviders || []).join(',');
	(function(){
		let cookiesVal = override.febboxCookies || merged.febboxCookies || [];
		if(typeof cookiesVal === 'string') {
			const trimmed = cookiesVal.trim();
			if(trimmed.startsWith('[') && trimmed.endsWith(']')) { try { const arr = JSON.parse(trimmed); if(Array.isArray(arr)) cookiesVal = arr; } catch{} }
			else if (trimmed.includes(',') || trimmed.includes('\n') || trimmed.includes(';')) {
				cookiesVal = trimmed.split(/[\n;,]+/).map(s=>s.trim()).filter(Boolean);
			} else if(trimmed) cookiesVal = [trimmed]; else cookiesVal = [];
		}
		if(!Array.isArray(cookiesVal)) cookiesVal = [];
		setFebboxCookies(cookiesVal);
	})();
	(function(){
		let keys = override.tmdbApiKeys || merged.tmdbApiKeys || [];
		if(!Array.isArray(keys)) {
			if (override.tmdbApiKey) keys = [override.tmdbApiKey];
			else if (merged.tmdbApiKey) keys = [merged.tmdbApiKey];
			else keys = [];
		}
		setTmdbKeys(keys);
	})();
	(function(){
		const tokenHash = override.streamTokenHash !== undefined ? override.streamTokenHash : merged.streamTokenHash;
		renderStreamToken(typeof tokenHash === 'string' ? tokenHash : null);
	})();
	const mqRaw = override.minQualitiesRaw !== undefined ? override.minQualitiesRaw : (merged.minQualitiesRaw || '');
	const presetValues = ['all','480p','720p','1080p','1440p','2160p'];
	let matchedPreset = presetValues.includes((mqRaw||'').toLowerCase()) ? mqRaw.toLowerCase() : (mqRaw? 'custom':'all');
	const presetInput = document.querySelector(`input[name="qualityPreset"][value="${matchedPreset}"]`) || document.querySelector('input[name="qualityPreset"][value="all"]');
	if (presetInput) presetInput.checked = true;
	const customField = document.querySelector('textarea[name="minQualitiesRaw"]');
	if (customField) {
		if (matchedPreset === 'custom') { customField.disabled = false; customField.value = mqRaw; }
		else { customField.disabled = true; customField.value = ''; }
	}
	const excRaw = override.excludeCodecsRaw !== undefined ? override.excludeCodecsRaw : (merged.excludeCodecsRaw || '');
	let parsed = null; try { if(excRaw && /[\{\[]/.test(excRaw)) parsed = JSON.parse(excRaw); } catch {}
	let mode = 'none';
	if(parsed){
		const dv = parsed.excludeDV === true;
		const hdr = parsed.excludeHDR === true;
		if(!dv && !hdr) mode = 'none';
		else if(dv && hdr) mode = 'all';
		else if(dv && !hdr) mode = 'dv';
		else if(hdr && !dv) mode = 'hdr';
		else mode = 'advanced';
	} else if(excRaw){
		if(/excludeDV":true/.test(excRaw) && !/excludeHDR":true/.test(excRaw)) mode='dv';
		else if(/excludeHDR":true/.test(excRaw) && !/excludeDV":true/.test(excRaw)) mode='hdr';
		else mode='advanced';
	}
	const presetInputC = document.querySelector(`input[name="codecPreset"][value="${mode}"]`) || document.querySelector('input[name="codecPreset"][value="all"]');
	if(presetInputC) presetInputC.checked = true;
	const codecTa = document.querySelector('textarea[name="excludeCodecsRaw"]');
	if(mode==='advanced') { codecTa.disabled=false; codecTa.value = excRaw || JSON.stringify({excludeDV:false,excludeHDR:false}); }
	else { codecTa.disabled=true; codecTa.value=''; }
	document.getElementById('currentCfg').textContent = JSON.stringify(merged, null, 2);
	document.getElementById('overrideCfg').textContent = Object.keys(override).length? JSON.stringify(override,null,2): '(none)';
	document.getElementById('bootWarn').style.display = (!merged.febboxCookies || merged.febboxCookies.length===0)? 'block':'none';
	// Removed version & overrides pills from UI; logic deleted
	const cacheBanner = document.getElementById('cacheDisabledBanner'); if(cacheBanner) cacheBanner.style.display = merged.disableCache? 'block':'none';
	const tmdbBanner = document.getElementById('tmdbMissingBanner');
	if(tmdbBanner){
		const tmdbMissing = !((override.tmdbApiKeys && override.tmdbApiKeys.length) || (merged.tmdbApiKeys && merged.tmdbApiKeys.length) || override.tmdbApiKey || merged.tmdbApiKey);
		const tmdbProvidersEnabled = [
			merged.enableShowboxProvider !== false,
			merged.enable4khdhubProvider !== false
		].some(Boolean);
		tmdbBanner.style.display = (tmdbMissing && tmdbProvidersEnabled)? 'block':'none';
	}
	const advBools = [
		['enable4khdhubProvider','adv_enable4khdhub'],
		['enableVixsrcProvider','adv_enableVixsrc'],
		['enableProxy','adv_enableProxy'],
		['disableCache','adv_disableCache'],
		['enablePStreamApi','adv_enablePStream'],
		['disableUrlValidation','adv_disableUrlValidation'],
		['disable4khdhubUrlValidation','adv_disable4khdhubValidation']
	];
	advBools.forEach(([cfgKey, elName])=>{ const el = f.elements[elName]; if(!el) return; const src = (override[cfgKey]!==undefined? override[cfgKey] : merged[cfgKey]); if(el.type==='checkbox'){ el.checked = !!src; } else { el.value = src? 'true':''; } });
	const advTexts = [
	['showboxCacheDir','adv_showboxCacheDir']
	];
	advTexts.forEach(([cfgKey, elName])=>{ const el = f.elements[elName]; if(!el) return; const val = override[cfgKey]!==undefined? override[cfgKey] : merged[cfgKey]; el.value = val || ''; });
	// Sync checkbox style advanced flags
	const advFlagMap = {
		adv_disableCache: 'disableCache',
		adv_disableUrlValidation: 'disableUrlValidation',
		adv_disable4khdhubValidation: 'disable4khdhubUrlValidation'
	};
	Object.entries(advFlagMap).forEach(([inputName, cfgKey]) => {
		const el = f.elements[inputName];
		if(!el) return;
		const val = override[cfgKey] !== undefined ? override[cfgKey] : merged[cfgKey];
		el.checked = !!val;
	});
}

async function reload(){
	try {
		const data = await fetchConfig();
		fillForm(data);
		renderProviderMatrix(data.merged);
		validate();
		setStatus('');
	} catch(e){ setStatus('Load failed: '+e.message,true); }
}

function setStatus(msg, isErr){
	const el = document.getElementById('status');
	el.textContent = msg;
	el.style.color = isErr? '#dc2626':'inherit';
}

async function save(){
	const f = document.getElementById('cfgForm');
	const payload = {};
	const dp = f.elements['defaultProviders'].value.trim();
	if (dp) payload.defaultProviders = dp.split(/[\s,]+/).filter(Boolean);
	['port'].forEach(k=>{
		if(!f.elements[k]) return;
		const v = f.elements[k].value.trim();
		payload[k] = v? v : null;
	});
	const selPreset = document.querySelector('input[name="qualityPreset"]:checked');
	if (selPreset) {
		if (selPreset.value === 'custom') {
			const cv = f.elements['minQualitiesRaw'].value.trim();
			if (cv) payload.minQualitiesRaw = cv; else payload.minQualitiesRaw = null;
		} else {
			payload.minQualitiesRaw = selPreset.value === 'all' ? 'all' : selPreset.value;
		}
	}
	const cPreset = document.querySelector('input[name="codecPreset"]:checked');
	if(cPreset){
		if(cPreset.value==='none') payload.excludeCodecsRaw = JSON.stringify({excludeDV:false,excludeHDR:false});
		else if(cPreset.value==='all') payload.excludeCodecsRaw = JSON.stringify({excludeDV:true,excludeHDR:true});
		else if(cPreset.value==='dv') payload.excludeCodecsRaw = JSON.stringify({excludeDV:true,excludeHDR:false});
		else if(cPreset.value==='hdr') payload.excludeCodecsRaw = JSON.stringify({excludeDV:false,excludeHDR:true});
		else if(cPreset.value==='advanced') {
			const raw = document.querySelector('textarea[name="excludeCodecsRaw"]').value.trim();
			payload.excludeCodecsRaw = raw || null;
		}
	}
	const drSel = f.elements['defaultRegion'];
	if (drSel) payload.defaultRegion = drSel.value ? drSel.value : null;
	const cookiesHidden = f.elements['febboxCookiesHidden'];
	if(cookiesHidden){
		const cookiesVal = cookiesHidden.value.trim();
		payload.febboxCookies = cookiesVal? cookiesVal.split(',').filter(Boolean) : [];
	}
	const boolMap = {
		adv_enable4khdhub:'enable4khdhubProvider',
		adv_enableVixsrc:'enableVixsrcProvider',
		adv_enableProxy:'enableProxy',
		adv_disableCache:'disableCache',
		adv_enablePStream:'enablePStreamApi',
		adv_disableUrlValidation:'disableUrlValidation',
		adv_disable4khdhubValidation:'disable4khdhubUrlValidation'
	};
	Object.entries(boolMap).forEach(([formName,cfgKey])=>{ const el = f.elements[formName]; if(el) payload[cfgKey] = !!el.checked; });
	const textMap = { adv_showboxCacheDir:'showboxCacheDir' };
	Object.entries(textMap).forEach(([formName,cfgKey])=>{ const el = f.elements[formName]; if(!el) return; const v = el.value.trim(); payload[cfgKey] = v? v : null; });
	const tmdbHidden = f.elements['tmdbApiKeysHidden'];
	if (tmdbHidden){
		const raw = tmdbHidden.value.trim();
		payload.tmdbApiKeys = raw? raw.split(',').filter(Boolean) : [];
		payload.tmdbApiKey = null;
	}
	try {
		const r = await fetch(U('/api/config'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
		const js = await r.json();
		if(!js.success) throw new Error(js.error||'Save failed');
		setStatus('Saved ✔');
		fillForm(js);
	} catch(e){ setStatus(e.message,true); }
}

function openConfirmReset(){
	const modal = document.getElementById('confirmReset');
	if(!modal) return Promise.resolve(false);
	// Respect persisted preference
	try {
		const skip = localStorage.getItem('ns_confirmReset_skip') === '1';
		if (skip) return Promise.resolve(true);
	} catch {}
	modal.classList.add('show');
	return new Promise(resolve => {
		const onClick = (e)=>{
			const action = e.target?.dataset?.action;
			if(action==='confirm'){
				try {
					const dontAsk = modal.querySelector('#confirmResetDontAsk')?.checked;
					if (dontAsk) localStorage.setItem('ns_confirmReset_skip','1');
				} catch {}
				cleanup(); resolve(true);
			}
			if(action==='cancel' || e.target===modal.querySelector('.modal-backdrop')){ cleanup(); resolve(false); }
		};
		function onKey(e){ if(e.key==='Escape'){ cleanup(); resolve(false); } }
		function cleanup(){ modal.classList.remove('show'); modal.removeEventListener('click', onClick); document.removeEventListener('keydown', onKey); }
		modal.addEventListener('click', onClick);
		document.addEventListener('keydown', onKey);
	});
}

function openConfirmRestart(){
	const modal = document.getElementById('confirmRestart');
	if(!modal) return Promise.resolve(false);
	modal.classList.add('show');
	return new Promise(resolve => {
		const onClick = (e)=>{
			const action = e.target?.dataset?.action;
			if(action==='confirm'){ cleanup(); resolve(true); }
			if(action==='cancel' || e.target===modal.querySelector('.modal-backdrop')){ cleanup(); resolve(false); }
		};
		function onKey(e){ if(e.key==='Escape'){ cleanup(); resolve(false); } }
		function cleanup(){ modal.classList.remove('show'); modal.removeEventListener('click', onClick); document.removeEventListener('keydown', onKey); }
		modal.addEventListener('click', onClick);
		document.addEventListener('keydown', onKey);
	});
}

async function clearAll(){
	const confirmed = await openConfirmReset();
	if(!confirmed) return;
	// To truly reset to app defaults, we must:
	// - Explicitly clear arrays so env fallbacks don't persist
	// - Set boolean flags to their default values (rather than null)
	// - Null legacy single TMDB key
	const payload = {
		port: null,
		defaultRegion: null,
		defaultProviders: [],
		minQualitiesRaw: 'all',
		excludeCodecsRaw: JSON.stringify({excludeDV:false,excludeHDR:false}),
		// Explicit empty arrays ensure override wins over any prior env mirror
		febboxCookies: [],
		tmdbApiKeys: [],
		tmdbApiKey: null,
		// Provider enable flags default to true
		enableShowboxProvider: true,
		enable4khdhubProvider: true,
		enableVixsrcProvider: true,
		enableProxy: false,
		// Other defaults
		disableCache: false,
		enablePStreamApi: true,
		disableUrlValidation: false,
		disable4khdhubUrlValidation: false,
		showboxCacheDir: null,
		providerCheckTmdbId: null,
		animeProviderCheckTmdbId: null,
		providerCheckType: null,
		providerCheckSeriesTmdbId: null,
		providerCheckSeason: null,
		providerCheckEpisode: null,
		// Drop the provider category map override so the shipped defaults apply
		providerMap: null,
		movieboxSettings: {
			subtitles: true,
			all_audio_tracks: true,
			hardsub_tracks: true,
			debug_logs: true,
			res_2160p: true,
			res_1440p: true,
			res_1080p: true,
			res_720p: true,
			res_480p: true,
			res_360p: true
		},
		vidfastProxyEnabled: false,
		vidrockProxyEnabled: false,
		vidyProxyEnabled: false,
		bingebangProxyEnabled: false,
		videasyProxyEnabled: false,
		vidloveProxyEnabled: false,
		superstreamProxyEnabled: false,
		bowlerProxyEnabled: false,
		cinesrcProxyEnabled: false,
		barbarianProxyEnabled: false,
		framextvProxyEnabled: false,
		minerProxyEnabled: false,
		titanProxyEnabled: false,
		valkyrieProxyEnabled: false,
		movieboxPreferredProxyEnabled: true,
		vidfastPreferredProxyEnabled: true,
		vidrockPreferredProxyEnabled: true,
		vidyPreferredProxyEnabled: true,
		bingebangPreferredProxyEnabled: true,
		videasyPreferredProxyEnabled: true,
		vidlovePreferredProxyEnabled: true,
		superstreamPreferredProxyEnabled: true,
		bowlerPreferredProxyEnabled: true,
		cinesrcPreferredProxyEnabled: true,
		barbarianPreferredProxyEnabled: true,
		framextvPreferredProxyEnabled: true,
		minerPreferredProxyEnabled: true,
		titanPreferredProxyEnabled: true,
		valkyriePreferredProxyEnabled: true,
		// Stream auth returns to "disabled" (env may still supply a hash)
		streamTokenHash: null
	};
	try {
		const r = await fetch(U('/api/config'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
		const js = await r.json();
		if(!js.success) throw new Error(js.error||'Clear failed');
		setStatus('All settings reset to defaults');
		fillForm(js);
		// Re-render provider matrix immediately so toggles reflect defaults without page refresh
		try { renderProviderMatrix(js.merged); } catch {}
		validate();
	} catch(e){ setStatus(e.message,true); }
}

function setTheme(t){
	document.documentElement.dataset.theme = t;
	document.documentElement.dataset.bsTheme = t;
	localStorage.setItem('ns_theme', t);
}
function initTheme(){
	const saved = localStorage.getItem('ns_theme');
	setTheme(saved || 'dark');
}
function toggleTheme(){
	setTheme(document.documentElement.dataset.theme === 'dark' ? 'light':'dark');
}

let endpointsLoading = false;
async function loadEndpoints(){
	if(endpointsLoading) return;
	const list = document.getElementById('endpointsList');
	const count = document.getElementById('endpointCount');
	if(!list) return;
	endpointsLoading = true;
	list.replaceChildren();
	for(let i=0;i<5;i++){
		const loading = document.createElement('div');
		loading.className='endpoint-card endpoint-card--loading';
		const method = document.createElement('span');
		method.className='endpoint-skeleton endpoint-skeleton--method';
		const path = document.createElement('span');
		path.className='endpoint-skeleton endpoint-skeleton--path';
		loading.append(method,path);
		list.appendChild(loading);
	}
	if(count) count.textContent='Loading endpoints...';
	try{
		const response=await fetch(U('/api/status'), {cache:'no-store'});
		if(!response.ok) throw new Error(`HTTP ${response.status}`);
		const data=await response.json();
		if(!data.success) throw new Error(data.error || 'Status error');
		const entries = Array.isArray(data.endpoints) ? data.endpoints.slice() : [];
		if(!entries.some(entry => String(entry).includes('/api/fastload/results'))){
			entries.push('GET /api/fastload/results');
		}
		renderEndpoints(entries);
	}catch(error){
		list.replaceChildren();
		const failure=document.createElement('div');
		failure.className='endpoints-error';
		failure.append(document.createTextNode(`Failed to load endpoints: ${error.message}`));
		list.appendChild(failure);
		if(count) count.textContent='Unavailable';
	}finally{
		endpointsLoading=false;
	}
}

function renderEndpoints(endpoints){
	const list=document.getElementById('endpointsList');
	const count=document.getElementById('endpointCount');
	const search=document.getElementById('endpointSearch');
	const refresh=document.getElementById('refreshEndpointsBtn');
	if(!list) return;
	if(refresh && refresh.dataset.bound !== '1'){
		refresh.dataset.bound='1';
		refresh.addEventListener('click',loadEndpoints);
	}
	list.replaceChildren();
	endpoints.forEach(entry=>{
		const match=String(entry).match(/^([A-Z]+)\s+(.+)$/);
		const method=match ? match[1] : 'GET';
		const path=match ? match[2] : String(entry);
		const routePath=path.replace(/\s*\([^)]*\)\s*$/,'').trim();
		const card=document.createElement('article');
		card.className='endpoint-card';
		card.dataset.search=entry.toLowerCase();

		const methodBadge=document.createElement('span');
		methodBadge.className=`endpoint-method endpoint-method--${method.toLowerCase()}`;
		methodBadge.textContent=method;

		const pathText=document.createElement('code');
		pathText.className='endpoint-path';
		pathText.textContent=path;

		const copy=document.createElement('button');
		copy.type='button';
		copy.className='endpoint-copy';
		copy.title=`Copy ${method} ${path}`;
		copy.setAttribute('aria-label',`Copy ${method} ${path}`);
		const copyIcon=document.createElement('i');
		copyIcon.className='bi bi-copy';
		copyIcon.setAttribute('aria-hidden','true');
		copy.appendChild(copyIcon);
		copy.addEventListener('click',async()=>{
			try{
				await navigator.clipboard.writeText(`${method} ${path}`);
				copy.className='endpoint-copy endpoint-copy--done';
				copyIcon.className='bi bi-check2';
				setTimeout(()=>{copy.className='endpoint-copy';copyIcon.className='bi bi-copy';},1200);
			}catch{}
		});

		const actions=document.createElement('div');
		actions.className='endpoint-actions';
		const open=document.createElement('a');
		open.className='endpoint-open';
		open.href=U(routePath);
		open.target='_blank';
		open.rel='noopener noreferrer';
		open.title=`Open ${method} ${routePath} in a new tab (the browser sends GET)`;
		open.setAttribute('aria-label',`Open ${method} ${routePath} route in a new tab`);
		const openIcon=document.createElement('i');
		openIcon.className='bi bi-box-arrow-up-right';
		openIcon.setAttribute('aria-hidden','true');
		open.appendChild(openIcon);
		actions.append(copy,open);
		card.append(methodBadge,pathText,actions);
		list.appendChild(card);
	});
	if(count) count.textContent=`${endpoints.length} endpoint${endpoints.length===1?'':'s'}`;
	if(search && search.dataset.bound !== '1'){
		search.dataset.bound='1';
		search.addEventListener('input',()=>{
			const query=search.value.trim().toLowerCase();
			let visible=0;
			list.querySelectorAll('.endpoint-card:not(.endpoint-card--loading)').forEach(card=>{
				const match=card.dataset.search.includes(query);
				card.hidden=!match;
				if(match) visible++;
			});
			if(count) count.textContent=query ? `${visible} matching endpoint${visible===1?'':'s'}` : `${endpoints.length} endpoint${endpoints.length===1?'':'s'}`;
		});
	}
}
	const FASTLOAD_SAMPLES = {
		movies: {
			label: 'Movies', type: 'movie',
			items: [
				{ id:'550', title:'Fight Club' },
				{ id:'278', title:'The Shawshank Redemption' },
				{ id:'157336', title:'Interstellar' },
				{ id:'27205', title:'Inception' },
				{ id:'603', title:'The Matrix' }
			]
		},
		tv: {
			label: 'TV shows', type: 'series', season:1, episode:1,
			items: [
				{ id:'1396', title:'Breaking Bad' },
				{ id:'1399', title:'Game of Thrones' },
				{ id:'1402', title:'The Walking Dead' },
				{ id:'1622', title:'Supernatural' },
				{ id:'66732', title:'Stranger Things' }
			]
		},
		anime: {
			label: 'Anime TV shows', type: 'anime', season:1, episode:1,
			items: [
				{ id:'1429', title:'Attack on Titan' },
				{ id:'13916', title:'Death Note' },
				{ id:'63926', title:'One-Punch Man' },
				{ id:'65930', title:'My Hero Academia' },
				{ id:'85937', title:'Demon Slayer: Kimetsu no Yaiba' }
			]
		}
	};
	const FASTLOAD_CATEGORY_ORDER = ['movies','tv','anime'];
	let fastloadRunning = false;
	let fastloadSelectedItems = null;

	function fastloadCheckCount(){
		const input = document.getElementById('fastloadCheckCount');
		const count = Number(input && input.value || 5);
		return Number.isInteger(count) && count >= 1 && count <= 5 ? count : 5;
	}

	function pickFastloadItems(items, count){
		const shuffled = items.slice();
		for(let index=shuffled.length-1;index>0;index--){
			const other = Math.floor(Math.random()*(index+1));
			[shuffled[index],shuffled[other]] = [shuffled[other],shuffled[index]];
		}
		return shuffled.slice(0,Math.min(count,shuffled.length));
	}

	function fastloadCategoriesFor(provider, map){
		const name = String(provider.name || '').toLowerCase();
		const categories = map[name] || map[provider.name] || provider.categories || provider.serves || [];
		const tokens = (Array.isArray(categories) ? categories : [categories])
			.filter(Boolean).map(value => String(value).trim().toLowerCase());
		const both = tokens.includes('movies_tv') || tokens.includes('moviestv');
		const result = [];
		if(tokens.includes('movies') || both) result.push('movies');
		if(tokens.includes('tv') || both) result.push('tv');
		if(tokens.includes('anime')) result.push('anime');
		return result;
	}

	function makeFastloadResult(provider, category, selectedItems){
		const items = Array.isArray(selectedItems) ? selectedItems : null;
		return {
			name:provider.name, provider, category, items, samples:Array(items ? items.length : fastloadCheckCount()).fill(null),
			elapsedTotal:0, successCount:0, streamCount:0, completedCount:0,
			active:false, done:false, disabled:provider.enabled === false
		};
	}

	function renderFastloadGroups(groups, totals, sortComplete){
		const root = document.getElementById('fastloadResults');
		if(!root) return;
		root.replaceChildren();
		FASTLOAD_CATEGORY_ORDER.filter(category => Object.prototype.hasOwnProperty.call(groups, category)).forEach(category=>{
			const spec = FASTLOAD_SAMPLES[category];
			const allResults = groups[category].slice();
			const results = sortComplete ? allResults.filter(result=>result.streamCount > 0) : allResults;
			if(sortComplete) results.sort((a,b)=>{
				const avgA = a.successCount ? a.elapsedTotal / a.successCount : Infinity;
				const avgB = b.successCount ? b.elapsedTotal / b.successCount : Infinity;
				return avgA - avgB || a.name.localeCompare(b.name);
			});
			const section = document.createElement('section');
			section.className = 'fastload-category';
			const header = document.createElement('header');
			header.className = 'fastload-category__header';
			const heading = document.createElement('h2');
			heading.textContent = spec.label;
			const progress = document.createElement('span');
			const completed = groups[category].filter(result=>result.done).length;
			const selectedItems = fastloadSelectedItems && fastloadSelectedItems[category];
			const sampleDescription = selectedItems
				? `IDs: ${selectedItems.map(item=>item.id).join(', ')}`
				: `Random ${fastloadCheckCount()} of ${spec.items.map(item=>item.id).join(', ')}`;
			progress.textContent = `${completed}/${totals[category] || 0} providers complete · ${sampleDescription}`;
			header.append(heading, progress);
			section.appendChild(header);
			if(!results.length){
				const empty = document.createElement('div');
				empty.className = 'fastload-empty';
				empty.textContent = sortComplete && allResults.length
					? 'No providers returned streams for the selected sample IDs.'
					: 'No enabled providers are assigned to this map.';
				section.appendChild(empty);
				root.appendChild(section);
				return;
			}
			const wrap = document.createElement('div');
			wrap.className = 'fastload-table-wrap';
			const table = document.createElement('table');
			table.className = 'fastload-table';
			const thead = document.createElement('thead');
			const headerRow = document.createElement('tr');
			['Rank','Provider','Average','Successful checks','Streams','Sample times (ms)','Progress'].forEach(label=>{
				const th = document.createElement('th'); th.textContent = label; headerRow.appendChild(th);
			});
			thead.appendChild(headerRow);
			const tbody = document.createElement('tbody');
			results.forEach((result,index)=>{
				const checkCount = result.samples.length;
				const row = document.createElement('tr');
				const rank = document.createElement('td'); rank.textContent = sortComplete ? String(index+1) : '—';
				const name = document.createElement('td'); name.textContent = result.name;
				const average = document.createElement('td');
				average.className = 'fastload-time' + (result.done && !result.successCount ? ' fastload-time--none' : '');
				average.textContent = result.successCount
					? `${Math.round(result.elapsedTotal/result.successCount)} ms`
					: (result.disabled ? 'Disabled' : (result.done ? 'No successful samples' : '—'));
				const checks = document.createElement('td');
				checks.className = result.done && result.successCount < checkCount && !result.disabled ? 'fastload-errors' : '';
				checks.textContent = result.disabled ? '—' : `${result.successCount}/${checkCount}`;
				const streamCount = document.createElement('td'); streamCount.textContent = String(result.streamCount);
				const timings = document.createElement('td');
				timings.textContent = result.samples.map(sample=>sample ? (sample.ok ? String(sample.elapsedMs) : '×') : '—').join(' · ');
				timings.title = result.samples.map((sample,i)=>{
					const title = result.items && result.items[i] ? result.items[i].title : `Check ${i+1}`;
					return sample ? `${title}: ${sample.ok ? `${sample.elapsedMs} ms, ${sample.streams} streams` : (sample.error || 'request failed')}` : `${title}: pending`;
				}).join('\n');
				const progressCell = document.createElement('td');
				const progressLabel = document.createElement('span');
				progressLabel.className = 'fastload-progress__label';
				progressLabel.textContent = result.disabled ? 'Disabled · skipped' : (result.done ? `Complete · ${result.completedCount}/${checkCount}` : (result.active ? `Testing · ${result.completedCount}/${checkCount}` : `Waiting to check · ${result.completedCount}/${checkCount}`));
				const track = document.createElement('span');
				track.className = 'fastload-progress__track';
				track.setAttribute('role','progressbar');
				track.setAttribute('aria-label',`${result.name} benchmark progress`);
				track.setAttribute('aria-valuemin','0');
				track.setAttribute('aria-valuemax',String(checkCount));
				track.setAttribute('aria-valuenow',String(result.completedCount));
				const fill = document.createElement('span');
				fill.className = 'fastload-progress__fill';
				fill.style.width = `${Math.round(result.completedCount/checkCount*100)}%`;
				track.appendChild(fill); progressCell.append(progressLabel,track);
				row.append(rank,name,average,checks,streamCount,timings,progressCell);
				tbody.appendChild(row);
			});
			table.append(thead,tbody); wrap.appendChild(table); section.appendChild(wrap); root.appendChild(section);
		});
	}

	function fastloadGroupsFor(providers, map, categories){
		const groups = Object.fromEntries(categories.map(category=>[category,[]]));
		const totals = Object.fromEntries(categories.map(category=>[category,0]));
		providers.filter(provider=>provider && provider.name && provider.enabled !== false).forEach(provider=>{
			const assigned = fastloadCategoriesFor(provider,map);
			categories.forEach(category=>{
				if(assigned.includes(category)){
					groups[category].push(makeFastloadResult(provider,category,fastloadSelectedItems && fastloadSelectedItems[category]));
					totals[category]++;
				}
			});
		});
		return {groups,totals};
	}

	async function fetchFastloadMapData(){
		const [mapResponse, providersResponse] = await Promise.all([
			fetch(U('/api/provider-map'),{cache:'no-store'}),
			fetch(U('/api/providers'),{cache:'no-store'})
		]);
		const [mapPayload, providersPayload] = await Promise.all([mapResponse.json(),providersResponse.json()]);
		if(!mapResponse.ok || !mapPayload.success || !mapPayload.map) throw new Error(mapPayload.error || `Provider map request failed (HTTP ${mapResponse.status})`);
		if(!providersResponse.ok || !providersPayload.success || !Array.isArray(providersPayload.providers)) throw new Error(providersPayload.error || `Provider list request failed (HTTP ${providersResponse.status})`);
		return {map:mapPayload.map,providers:providersPayload.providers};
	}

	let fastloadPreviewRequest = 0;
	async function loadFastloadPreview(){
		if(fastloadRunning) return;
		const selector = document.getElementById('fastloadCategory');
		const status = document.getElementById('fastloadStatus');
		if(!selector || !status) return;
		const requestId = ++fastloadPreviewRequest;
		status.classList.remove('is-error');
		status.textContent = 'Loading providers for the selected map…';
		try {
			const data = await fetchFastloadMapData();
			if(requestId !== fastloadPreviewRequest || fastloadRunning || selector.value === '') return;
			const categories = selector.value === 'all' ? FASTLOAD_CATEGORY_ORDER : [selector.value];
			const {groups,totals} = fastloadGroupsFor(data.providers,data.map,categories);
			renderFastloadGroups(groups,totals,false);
			const count = Object.values(totals).reduce((sum,value)=>sum+value,0);
			status.textContent = `${count} mapped providers shown. Click Check fast load to start.`;
		}catch(error){
			if(requestId !== fastloadPreviewRequest) return;
			status.textContent = error.message || 'Unable to load providers for this map.';
			status.classList.add('is-error');
		}
	}
	function onFastloadSelectionChange(){
		fastloadSelectedItems = null;
		loadFastloadPreview();
	}
	window.fastloadMapSelectionChanged = onFastloadSelectionChange;

	async function fastloadProvider(provider, category, result, onProgress){
		const spec = FASTLOAD_SAMPLES[category];
		const items = result.items || spec.items;
		const token = currentStreamTokenHash();
		result.active = true;
		onProgress();
		for(let index=0;index<items.length;index++){
			const item = items[index];
			const params = new URLSearchParams();
			if(token) params.set('token',token);
			if(spec.season !== undefined){ params.set('season',String(spec.season)); params.set('episode',String(spec.episode)); }
			const query = params.toString();
			const path = `/api/streams/${encodeURIComponent(provider.name)}/${spec.type}/${item.id}${query ? `?${query}` : ''}`;
			const controller = new AbortController();
			const timeout = setTimeout(()=>controller.abort(),30000);
			const started = performance.now();
			try {
				const response = await fetch(U(path),{cache:'no-store',signal:controller.signal});
				const payload = await response.json().catch(()=>null);
				const elapsedMs = Math.round(performance.now()-started);
				const ok = response.ok && payload && payload.success === true && Array.isArray(payload.streams);
				const sample = { ok:!!ok, elapsedMs, streams:ok ? payload.streams.length : 0, error:ok ? '' : (payload && (payload.message || payload.error) || `HTTP ${response.status}`) };
				result.samples[index] = sample;
				if(ok){ result.successCount++; result.elapsedTotal += elapsedMs; result.streamCount += sample.streams; }
			}catch(error){
				result.samples[index] = {ok:false,elapsedMs:Math.round(performance.now()-started),streams:0,error:error && error.name === 'AbortError' ? 'Request timed out' : (error.message || 'Request failed')};
			}finally{ clearTimeout(timeout); }
			result.completedCount = index+1;
			onProgress();
		}
		result.active = false; result.done = true; onProgress();
		return result;
	}

	async function runFastload(){
		if(fastloadRunning) return;
		const button = document.getElementById('runFastloadBtn');
		const selector = document.getElementById('fastloadCategory');
		const checkCountSelect = document.getElementById('fastloadCheckCount');
		const status = document.getElementById('fastloadStatus');
		if(!button || !selector || !checkCountSelect || !status) return;
		fastloadPreviewRequest++;
		fastloadRunning = true; button.disabled = true; selector.disabled = true; checkCountSelect.disabled = true; status.classList.remove('is-error');
		status.textContent = 'Loading provider maps…';
		try {
			const data = await fetchFastloadMapData();
			const categories = selector.value === 'all' ? FASTLOAD_CATEGORY_ORDER : [selector.value];
			const count = fastloadCheckCount();
			fastloadSelectedItems = Object.fromEntries(categories.map(category=>[
				category,pickFastloadItems(FASTLOAD_SAMPLES[category].items,count)
			]));
			const {groups,totals} = fastloadGroupsFor(data.providers,data.map,categories);
			const tasks = [];
			categories.forEach(category=>groups[category].forEach(result=>{
				if(result.disabled) result.done = true;
				else tasks.push({provider:result.provider,category,result});
			}));
			renderFastloadGroups(groups,totals,false);
			if(!tasks.length){
				renderFastloadGroups(groups,totals,true);
				status.textContent = 'No enabled providers are assigned to the selected map.';
				return;
			}
			let completed = 0;
			let nextTask = 0;
			const worker = async()=>{
				while(nextTask < tasks.length){
					const task = tasks[nextTask++];
					await fastloadProvider(task.provider,task.category,task.result,()=>{
						renderFastloadGroups(groups,totals,false);
						status.textContent = `Checking ${task.provider.name}: ${task.result.completedCount}/${task.result.samples.length} items · ${completed}/${tasks.length} providers complete`;
					});
					completed++;
					renderFastloadGroups(groups,totals,false);
					status.textContent = `Checking providers: ${completed}/${tasks.length} complete`;
				}
			};
			status.textContent = `Checking ${tasks.length} providers (up to 4 at once)…`;
			await Promise.all(Array.from({length:Math.min(4,tasks.length)},worker));
			renderFastloadGroups(groups,totals,true);
			try {
				const saved = await saveFastloadResults(groups, categories, selector.value, count);
				renderFastloadSaved(saved);
				const disabled = Array.isArray(saved.disabledProviders) ? saved.disabledProviders : [];
				status.textContent = `Fastload check complete. ${tasks.length} providers checked; saved ${saved.rows.length} with streams`
					+ (disabled.length ? `; disabled ${disabled.length} with no streams.` : '.');
			} catch(error){
				status.textContent = `Fastload check complete, but saving results failed: ${error.message}`;
				status.classList.add('is-error');
			}
		}catch(error){
			status.textContent = error.message || 'Fastload check failed.';
			status.classList.add('is-error');
		}finally{
			fastloadRunning = false; button.disabled = false; selector.disabled = false; checkCountSelect.disabled = false;
		}
	}

	let fastloadSavedSort = { key:'rank', direction:'asc' };
	function fastloadSavedCategoryLabel(category){
		if(category === 'all') return 'All maps';
		return (FASTLOAD_SAMPLES[category] && FASTLOAD_SAMPLES[category].label) || category || '—';
	}
	function fastloadSavedSortValue(row, key){
		switch(key){
			case 'rank': return Number(row.rank) || 0;
			case 'provider': return String(row.provider || '').toLowerCase();
			case 'category': return String(row.category || '').toLowerCase();
			case 'average': return Number.isFinite(row.average) ? row.average : Infinity;
			case 'successfulChecks': return Number(row.successfulChecks) || 0;
			case 'streams': return Number(row.streams) || 0;
			case 'sampleTimes': {
				const times = (row.sampleTimes || []).filter(value => typeof value === 'number' && Number.isFinite(value));
				return times.length ? times.reduce((sum,value)=>sum+value,0)/times.length : Infinity;
			}
			default: return 0;
		}
	}
	function renderFastloadSaved(saved){
		const meta = document.getElementById('fastloadSavedMeta');
		const host = document.getElementById('fastloadSavedTable');
		if(!host) return;
		const rows = saved && Array.isArray(saved.rows) ? saved.rows.filter(row => Number(row.streams) > 0) : [];
		if(meta){
			if(!saved) meta.textContent = 'No saved Fastload results yet.';
			else {
				const when = saved.completedAt ? new Date(saved.completedAt).toLocaleString() : 'unknown time';
				meta.textContent = `${when} · ${fastloadSavedCategoryLabel(saved.category)} · ${saved.checkCount || '?'} checks · ${rows.length} providers with streams`;
			}
		}
		host.replaceChildren();
		if(!rows.length){
			const empty = document.createElement('div');
			empty.className = 'fastload-empty';
			empty.textContent = saved
				? 'The last check saved no providers with streams.'
				: 'Run a check to save provider rankings.';
			host.appendChild(empty);
			return;
		}
		const columns = [
			{ key:'rank', label:'Rank' },
			{ key:'provider', label:'Provider' },
			{ key:'category', label:'Category' },
			{ key:'average', label:'Average' },
			{ key:'successfulChecks', label:'Successful checks' },
			{ key:'streams', label:'Streams' },
			{ key:'sampleTimes', label:'Sample times (ms)' }
		];
		rows.sort((a,b)=>{
			const av = fastloadSavedSortValue(a, fastloadSavedSort.key);
			const bv = fastloadSavedSortValue(b, fastloadSavedSort.key);
			let cmp = typeof av === 'string' ? av.localeCompare(bv) : (av - bv);
			if(cmp === 0) cmp = String(a.provider || '').localeCompare(String(b.provider || ''));
			return fastloadSavedSort.direction === 'asc' ? cmp : -cmp;
		});
		const table = document.createElement('table');
		table.className = 'fastload-table';
		const thead = document.createElement('thead');
		const headerRow = document.createElement('tr');
		columns.forEach(column=>{
			const th = document.createElement('th');
			th.scope = 'col';
			th.setAttribute('aria-sort', column.key === fastloadSavedSort.key ? (fastloadSavedSort.direction === 'asc' ? 'ascending' : 'descending') : 'none');
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = 'fastload-sort';
			btn.dataset.sort = column.key;
			btn.textContent = column.label;
			if(column.key === fastloadSavedSort.key){
				const arrow = document.createElement('span');
				arrow.className = 'fastload-sort__indicator';
				arrow.textContent = fastloadSavedSort.direction === 'asc' ? '▲' : '▼';
				btn.appendChild(arrow);
			}
			btn.addEventListener('click',()=>{
				if(fastloadSavedSort.key === column.key){
					fastloadSavedSort.direction = fastloadSavedSort.direction === 'asc' ? 'desc' : 'asc';
				} else {
					fastloadSavedSort.key = column.key;
					fastloadSavedSort.direction = 'asc';
				}
				renderFastloadSaved(saved);
			});
			th.appendChild(btn);
			headerRow.appendChild(th);
		});
		thead.appendChild(headerRow);
		const tbody = document.createElement('tbody');
		rows.forEach(row=>{
			const tr = document.createElement('tr');
			const rank = document.createElement('td'); rank.textContent = String(row.rank);
			const provider = document.createElement('td'); provider.textContent = row.provider || '—';
			const category = document.createElement('td'); category.textContent = fastloadSavedCategoryLabel(row.category);
			const average = document.createElement('td'); average.className = 'fastload-time'; average.textContent = Number.isFinite(row.average) ? `${Math.round(row.average)} ms` : '—';
			const times = Array.isArray(row.sampleTimes) ? row.sampleTimes : [];
			const checks = document.createElement('td'); checks.textContent = `${row.successfulChecks || 0}/${times.length}`;
			const streams = document.createElement('td'); streams.textContent = String(row.streams || 0);
			const samples = document.createElement('td'); samples.textContent = times.map(value => typeof value === 'number' ? String(value) : '×').join(' · ');
			tr.append(rank, provider, category, average, checks, streams, samples);
			tbody.appendChild(tr);
		});
		table.append(thead, tbody);
		host.appendChild(table);
	}
       async function loadFastloadSaved(){
               if(!document.getElementById('fastloadSavedTable')) return;
               try {
                       const response = await fetch(U('/api/fastload/results'), { cache:'no-store' });
                       const data = await response.json().catch(()=>null);
                       if(!response.ok || !data || data.success !== true) throw new Error('Failed to load saved Fastload results');
                       renderFastloadSaved(data.fastloadResults || null);
               } catch {
                       renderFastloadSaved(null);
               }
       }
       function fastloadZeroStreamProviders(groups, categories){
               const totals = new Map();
               categories.forEach(category=>{
                       (groups[category] || []).forEach(result=>{
                               if(!result || result.disabled || !result.done) return;
                               const name = result.name || (result.provider && result.provider.name);
                               if(!name) return;
                               const total = totals.get(name) || { streams: 0, successes: 0 };
                               total.streams += Number(result.streamCount) || 0;
                               total.successes += Number(result.successCount) || 0;
                               totals.set(name, total);
                       });
               });
               if(![...totals.values()].some(total => total.successes > 0)) return [];
               return [...totals.entries()]
                       .filter(([, total]) => total.streams === 0)
                       .map(([name]) => name);
       }
       async function saveFastloadResults(groups, categories, selection, checkCount){
		const rows = [];
		categories.forEach(category=>{
			const results = (groups[category] || []).filter(result => result.streamCount > 0).slice().sort((a,b)=>{
				const avgA = a.successCount ? a.elapsedTotal / a.successCount : Infinity;
				const avgB = b.successCount ? b.elapsedTotal / b.successCount : Infinity;
				return avgA - avgB || a.name.localeCompare(b.name);
			});
			results.forEach((result,index)=>{
				rows.push({
					rank: index + 1,
					provider: result.name,
					category,
					average: result.successCount ? Math.round(result.elapsedTotal / result.successCount) : null,
					successfulChecks: result.successCount,
					streams: result.streamCount,
					sampleTimes: result.samples.map(sample => sample && sample.ok ? sample.elapsedMs : null)
				});
			});
		});
		const disabledProviders = fastloadZeroStreamProviders(groups, categories);
		const payload = { completedAt: new Date().toISOString(), category: selection, checkCount, rows, disabledProviders };
		const patch = { fastloadResults: payload };
		disabledProviders.forEach(name=>{
			patch[`enable${name.charAt(0).toUpperCase() + name.slice(1)}Provider`] = false;
		});
		const response = await fetch(U('/api/config'), { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify(patch) });
		const data = await response.json().catch(()=>null);
		if(!response.ok || !data || data.success !== true) throw new Error(data && data.error || `HTTP ${response.status}`);
		return payload;
       }
	function bindFastload(){
		document.getElementById('runFastloadBtn')?.addEventListener('click',runFastload);
		document.getElementById('fastloadCheckCount')?.addEventListener('change',onFastloadSelectionChange);
	}

	function navTo(id){
document.querySelectorAll('.panel').forEach(p=>p.classList.toggle('active', p.id===id));
document.querySelectorAll('.nav-item').forEach(a=>a.classList.toggle('active', a.dataset.target===id));
if(history.replaceState) history.replaceState(null,'', '#'+id);
if(window.matchMedia('(max-width: 880px)').matches) toggleSidebar(false);
if(id==='panel-status') loadServerStatus();
if(id==='panel-endpoints') loadEndpoints();
if(id==='panel-provider-map' && window.__providerMap) window.__providerMap.load();
if(id==='panel-fastload'){ loadFastloadPreview(); loadFastloadSaved(); }
if(id==='panel-logs') startConsoleLogPolling();
else stopConsoleLogPolling();
}
function attachCoreListeners(){
	const saveBtn = document.getElementById('saveBtn');
	const reloadBtn = document.getElementById('reloadBtn');
	const clearBtn = document.getElementById('clearBtn');
	if(saveBtn) saveBtn.addEventListener('click', save);
	if(reloadBtn) reloadBtn.addEventListener('click', reload);
	if(clearBtn) clearBtn.addEventListener('click', clearAll);
}
function bindNavigation(){
	document.querySelectorAll('.nav .nav-item[data-target]').forEach(btn=>{
		btn.addEventListener('click', ()=> navTo(btn.dataset.target));
	});
	const themeBtn = document.querySelector('.nav .theme-toggle');
	if(themeBtn) themeBtn.addEventListener('click', toggleTheme);
}
function bindShellControls(){
	const burger = document.querySelector('.burger');
	if(burger) burger.addEventListener('click', ()=> toggleSidebar());
	const overlay = document.querySelector('.overlay');
	if(overlay) overlay.addEventListener('click', ()=> toggleSidebar(false));
}
async function verifySession(){
	try {
		const r = await fetch(U('/auth/session'),{cache:'no-store'});
		const j = await r.json();
		if(!j.authenticated){ location.replace(U('/?expired=1')); }
	} catch { location.replace(U('/?expired=1')); }
}

function formatStatusDuration(seconds){
	const total=Math.max(0,Math.floor(Number(seconds)||0));
	const days=Math.floor(total/86400);
	const hours=Math.floor((total%86400)/3600);
	const minutes=Math.floor((total%3600)/60);
	if(days) return `${days}d ${hours}h`;
	if(hours) return `${hours}h ${minutes}m`;
	return `${minutes}m`;
}

function renderStatusMetrics(metrics){
	const container=document.getElementById('statusMetrics');
	if(!container) return;
	const number=value=>Number(value||0).toLocaleString();
	const calls=metrics.providerCalls && typeof metrics.providerCalls==='object' ? metrics.providerCalls : {};
	const totalCalls=Object.values(calls).reduce((sum,value)=>sum+(Number(value)||0),0);
	const activeProviders=Object.keys(calls).length;
	const lastRequest=metrics.lastRequestAt ? new Date(metrics.lastRequestAt) : null;
	const lastRequestText=lastRequest && !Number.isNaN(lastRequest.getTime())
		? lastRequest.toLocaleTimeString([], {hour:'numeric',minute:'2-digit'})
		: 'No requests yet';
	const items=[
		{icon:'bi-clock-history',label:'Uptime',value:formatStatusDuration(metrics.uptimeSeconds),detail:'Since server start'},
		{icon:'bi-activity',label:'Total requests',value:number(metrics.requestsTotal),detail:'All API requests'},
		{icon:'bi-play-circle',label:'Stream requests',value:number(metrics.streamRequests),detail:'Stream lookups'},
		{icon:'bi-diagram-3',label:'Provider calls',value:number(totalCalls),detail:`Across ${number(activeProviders)} providers`},
		{icon:'bi-collection-play',label:'Streams returned',value:number(metrics.streamsReturned),detail:'Collected stream sources'},
		{icon:'bi-link-45deg',label:'TMDB lookups',value:number(metrics.tmdbToImdbLookups),detail:'TMDB to IMDb resolutions'},
		{icon:'bi-memory',label:'Memory',value:`${number(metrics.memoryMB)} MB`,detail:'Current process usage'},
		{icon:'bi-clock',label:'Last request',value:lastRequestText,detail:'Most recent API activity'}
	];
	container.replaceChildren();
	items.forEach(item=>{
		const card=document.createElement('article');
		card.className='status-metric';
		const iconWrap=document.createElement('span');
		iconWrap.className='status-metric__icon';
		const icon=document.createElement('i');
		icon.className=`bi ${item.icon}`;
		icon.setAttribute('aria-hidden','true');
		iconWrap.appendChild(icon);
		const label=document.createElement('span');
		label.className='status-metric__label';
		label.textContent=item.label;
		const value=document.createElement('strong');
		value.className='status-metric__value';
		value.textContent=item.value;
		const detail=document.createElement('span');
		detail.className='status-metric__detail';
		detail.textContent=item.detail;
		card.append(iconWrap,label,value,detail);
		container.appendChild(card);
	});
}

function renderStatusMetricError(message){
	const container=document.getElementById('statusMetrics');
	if(!container) return;
	container.replaceChildren();
	const error=document.createElement('p');
	error.className='status-metrics-error';
	error.textContent=message;
	container.appendChild(error);
}

async function loadServerStatus(){
	const metricsEl = document.getElementById('statusMetrics');
	const provEnhanced = document.getElementById('statusProvidersEnhanced');
	if(!metricsEl) return;
	metricsEl.replaceChildren();
	for(let i=0;i<8;i++){
		const skeleton=document.createElement('div');
		skeleton.className='status-metric status-metric--loading';
		metricsEl.appendChild(skeleton);
	}
	if(provEnhanced) provEnhanced.innerHTML = '<div class="prov-row">Loading...</div>';
	try {
		const r = await fetch(U('/api/status'));
		if(!r.ok) throw new Error('Status fetch failed');
		const j = await r.json();
		if(!j.success) throw new Error('Status error');
		renderStatusMetrics(j.metrics || {});
		const providerTotal=document.getElementById('statusProviderTotal');
		if(providerTotal){
			const total=(j.providers || []).length;
			const enabled=(j.providers || []).filter(provider=>provider.enabled).length;
			providerTotal.textContent=`${enabled} of ${total} enabled`;
		}
		const checkTmdbEl = document.getElementById('providerCheckTmdbId');
		if(checkTmdbEl) checkTmdbEl.value = j.providerCheckTmdbId || '278';
		const typeEl = document.getElementById('providerCheckType');
		if(typeEl && document.activeElement !== typeEl) typeEl.value = j.providerCheckType === 'series' ? 'series' : 'movie';
		const seriesIdEl = document.getElementById('providerCheckSeriesTmdbId');
		if(seriesIdEl && document.activeElement !== seriesIdEl) seriesIdEl.value = j.providerCheckSeriesTmdbId || '1396';
		const seasonEl = document.getElementById('providerCheckSeason');
		if(seasonEl && document.activeElement !== seasonEl) seasonEl.value = j.providerCheckSeason || '1';
		const episodeEl = document.getElementById('providerCheckEpisode');
		if(episodeEl && document.activeElement !== episodeEl) episodeEl.value = j.providerCheckEpisode || '1';
		if(typeof applyProviderCheckMode === 'function') applyProviderCheckMode();
		const animeCheckTmdbEl = document.getElementById('animeProviderCheckTmdbId');
		if(animeCheckTmdbEl && document.activeElement !== animeCheckTmdbEl) animeCheckTmdbEl.value = j.animeProviderCheckTmdbId || '1363974';
		if(provEnhanced){
			provEnhanced.innerHTML = '';
			const header = document.createElement('div');
			header.className='prov-row header';
			header.innerHTML = '<span>Provider</span><span>Enabled</span><span>Cookie</span><span>Cookie status</span><span>Check</span><span>Result</span>';
			provEnhanced.appendChild(header);
			j.providers.forEach(p=>{
				const row = document.createElement('div');
				row.className = 'prov-row';
				row.dataset.provider = p.name;
				row.dataset.category = p.category || 'MoviesTv';
				row.dataset.serves = JSON.stringify(p.serves || [p.category || 'movies_tv']);
				row.dataset.enabled = p.enabled ? '1' : '0';
				row.innerHTML = `<strong>${p.name}</strong>`+
					`<span class="prov-cell" data-label="Enabled"><span class="badge ${p.enabled? 'ok':'off'}">${p.enabled? 'On':'Off'}</span></span>`+
					`<span class="prov-cell" data-label="Cookie required"><span class="badge ${p.cookieRequired? 'warn':'off'}">${p.cookieRequired? 'Yes':'No'}</span></span>`+
					`<span class="prov-cell" data-label="Cookie status"><span class="badge ${p.cookieOk? 'ok':'fail'}">${p.cookieOk? 'Ready':'Missing'}</span></span>`+
					`<span class="prov-cell" data-label="Functional check"><span class="badge" data-role="functional" title="Run provider checks first">—</span></span>`+
					`<span class="prov-cell notes" data-label="Result"><span data-role="notes"></span></span>`;
				provEnhanced.appendChild(row);
			});
			applyStatusProviderFilter();
		}
	} catch(e){
		renderStatusMetricError('Unable to load status: '+e.message);
		const providerTotal=document.getElementById('statusProviderTotal');
		if(providerTotal) providerTotal.textContent='Status unavailable';
		if(provEnhanced) provEnhanced.innerHTML = '<div class="prov-row">Status load failed</div>';
	}
}
function applyStatusProviderFilter(){
	const container=document.getElementById('statusProvidersEnhanced');
	const filter=document.getElementById('hideDisabledStatusProviders');
	const status=document.getElementById('statusProviderFilterStatus');
	const empty=document.getElementById('statusProvidersEmpty');
	if(!container) return;
	const hideDisabled=!!(filter && filter.checked);
	const rows=Array.from(container.querySelectorAll('.prov-row:not(.header)'));
	let visible=0;
	let enabled=0;
	rows.forEach(row=>{
		const isEnabled=row.dataset.enabled==='1';
		if(isEnabled) enabled++;
		row.hidden=hideDisabled && !isEnabled;
		if(!row.hidden) visible++;
	});
	if(status){
		status.textContent=hideDisabled
			? `Showing ${visible} of ${rows.length} enabled providers`
			: `${rows.length} providers · ${enabled} enabled`;
	}
	if(empty) empty.hidden=!(hideDisabled && visible===0);
}
let providerChecksRunning = false;
async function readStreamCheckResponse(response){
	const body = await response.text();
	let data;
	try { data = JSON.parse(body); } catch {}
	if(!response.ok || (data && data.success === false)){
		const detail = data && (data.message || data.error);
		const fallback = body.trim().startsWith('<') ? response.statusText : body.trim();
		throw new Error(`HTTP ${response.status}: ${detail || fallback || 'Stream request failed'}`);
	}
	if(!data) throw new Error('Invalid JSON response from stream endpoint');
	return data;
}
// --- MoviesTv provider check: movie vs TV episode ---
function applyProviderCheckMode(){
	const typeEl = document.getElementById('providerCheckType');
	const movieRow = document.getElementById('providerCheckMovieRow');
	const seriesRow = document.getElementById('providerCheckSeriesRow');
	const hint = document.getElementById('providerCheckTypeHint');
	const isSeries = typeEl && typeEl.value === 'series';
	if(movieRow) movieRow.style.display = isSeries ? 'none' : 'flex';
	if(seriesRow) seriesRow.style.display = isSeries ? 'flex' : 'none';
	if(hint) hint.textContent = isSeries
		? 'TV show used to check MoviesTv providers (e.g. 1396 = Breaking Bad).'
		: 'Movie used to check MoviesTv providers (e.g. 278 = Shawshank Redemption).';
}
function readProviderCheckTarget(){
	const typeEl = document.getElementById('providerCheckType');
	if(typeEl && typeEl.value === 'series'){
		const idEl = document.getElementById('providerCheckSeriesTmdbId');
		const seasonEl = document.getElementById('providerCheckSeason');
		const episodeEl = document.getElementById('providerCheckEpisode');
		return {
			type: 'series',
			id: (idEl && idEl.value.trim()) || '1396',
			season: (seasonEl && seasonEl.value.trim()) || '1',
			episode: (episodeEl && episodeEl.value.trim()) || '1'
		};
	}
	const movieEl = document.getElementById('providerCheckTmdbId');
	return { type: 'movie', id: (movieEl && movieEl.value.trim()) || '278' };
}
// A series target for providers that only serve TV, independent of the
// currently selected check type.
function readSeriesCheckTarget(){
	const idEl = document.getElementById('providerCheckSeriesTmdbId');
	const seasonEl = document.getElementById('providerCheckSeason');
	const episodeEl = document.getElementById('providerCheckEpisode');
	return {
		type: 'series',
		id: (idEl && idEl.value.trim()) || '1396',
		season: (seasonEl && seasonEl.value.trim()) || '1',
		episode: (episodeEl && episodeEl.value.trim()) || '1'
	};
}
async function saveProviderCheckSeries(){
	const target = readProviderCheckTarget();
	if(!/^\d+$/.test(target.id)){ setStatus('TMDB ID must be numeric', true); return; }
	if(!/^\d+$/.test(target.season) || Number(target.season) < 1){ setStatus('Season must be a positive number', true); return; }
	if(!/^\d+$/.test(target.episode) || Number(target.episode) < 1){ setStatus('Episode must be a positive number', true); return; }
	try {
		const r = await fetch(U('/api/config'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
			providerCheckType: 'series',
			providerCheckSeriesTmdbId: target.id,
			providerCheckSeason: Number(target.season),
			providerCheckEpisode: Number(target.episode)
		})});
		const js = await r.json();
		if(!js.success) throw new Error(js.error||'Save failed');
		setStatus(`TV provider check saved: ${target.id} S${target.season}E${target.episode}`);
	} catch(e){ setStatus(e.message, true); }
}
async function runProviderFunctionalChecks(){
	if(providerChecksRunning) return;
	const checkTarget = readProviderCheckTarget();
	const targetTmdb = checkTarget.id;
	const animeCheckTmdbEl = document.getElementById('animeProviderCheckTmdbId');
	const animeTargetTmdb = (animeCheckTmdbEl && animeCheckTmdbEl.value.trim()) || '1363974';
	const provEnhanced = document.getElementById('statusProvidersEnhanced');
	const summary = document.getElementById('providerCheckSummary');
	if(!provEnhanced || !summary) return;
	const runBtn = document.getElementById('runProviderChecksBtn');
	providerChecksRunning = true;
	if(runBtn) runBtn.disabled = true;
	summary.textContent = 'Running checks...';
	const rows = Array.from(provEnhanced.querySelectorAll('.prov-row:not(.header)'));
	// Disabled providers are skipped entirely and excluded from the totals,
	// so the summary only ever reports on providers that are actually active.
	const isRowEnabled = row => {
		if(row.dataset.enabled != null) return row.dataset.enabled === '1';
		const badge = row.children[1];
		return !!badge && badge.textContent.trim().toLowerCase() === 'on';
	};
	const enabledCount = rows.filter(isRowEnabled).length;
	let completed=0, passed=0;
	async function checkProvider(row){
		const name = row.dataset.provider;
		const funcBadge = row.querySelector('[data-role="functional"]');
		const notesEl = row.querySelector('[data-role="notes"]');
		if(funcBadge){ funcBadge.textContent='…'; funcBadge.className='badge'; }
		if(notesEl) notesEl.textContent='';
		// Skip disabled providers - not counted in the progress or the totals
		if(!isRowEnabled(row)){
			if(funcBadge){ funcBadge.textContent='skip'; funcBadge.className='badge off'; }
			return;
		}
		try {
			const token = currentStreamTokenHash();
			const tokenQuery = token ? `?token=${encodeURIComponent(token)}` : '';
			// Pick a check the provider can actually answer, based on the
			// categories it is mapped to in the Provider Map.
			let serves = [];
			try { serves = JSON.parse(row.dataset.serves || '[]'); } catch { serves = []; }
			const servesMovies = serves.includes('Movies');
			const servesTv = serves.includes('Tv');
			const animeOnly = serves.includes('Anime') && !servesMovies && !servesTv;
			let checkType, checkId, seriesTarget = null;
			if(animeOnly){
				checkType = 'anime';
				checkId = animeTargetTmdb;
			}else if(servesMovies && !servesTv){
				checkType = 'movie';
				checkId = checkTarget.id;
			}else if(servesTv && !servesMovies){
				checkType = 'series';
				seriesTarget = readSeriesCheckTarget();
				checkId = seriesTarget.id;
			}else{
				checkType = checkTarget.type;
				checkId = checkTarget.id;
				if(checkType === 'series') seriesTarget = checkTarget;
			}
			const seriesQuery = (checkType === 'series' && seriesTarget)
				? `&season=${encodeURIComponent(seriesTarget.season)}&episode=${encodeURIComponent(seriesTarget.episode)}`
				: '';
			const r = await fetch(U(`/api/streams/${name}/${checkType}/${checkId}${tokenQuery}${seriesQuery}`));
			const j = await readStreamCheckResponse(r);
			const isOk = j && Array.isArray(j.streams) && j.streams.length>0;
			if(isOk){
				passed++;
				if(funcBadge){ funcBadge.textContent='ok'; funcBadge.className='badge ok'; }
				if(notesEl) notesEl.textContent = `${j.streams.length} streams`;
			}else{
				if(funcBadge){ funcBadge.textContent='none'; funcBadge.className='badge fail'; }
				if(notesEl) notesEl.textContent = 'No streams array';
			}
		}catch(err){
			console.error(`[provider-check] ${name}: ${err.message}`);
			if(funcBadge){ funcBadge.textContent='fail'; funcBadge.className='badge fail'; }
			if(notesEl) notesEl.textContent = err.message;
		}
		completed++;
		summary.textContent = `Progress: ${completed}/${enabledCount} (passed: ${passed})`;
	}
	let nextRow = 0;
	async function worker(){
		while(nextRow < rows.length){
			const row = rows[nextRow++];
			await checkProvider(row);
		}
	}
	try {
		if(!enabledCount){
			summary.textContent = 'No enabled providers to check';
			return;
		}
		await Promise.all(Array.from({ length: Math.min(4, enabledCount) }, () => worker()));
		summary.textContent = `Checks complete: ${passed}/${enabledCount} passed`;
	} finally {
		providerChecksRunning = false;
		if(runBtn) runBtn.disabled = false;
	}
}
async function saveProviderCheckTmdbId(){
	const input = document.getElementById('providerCheckTmdbId');
	const val = (input ? input.value : '').trim();
	if(!val){ setStatus('Enter a TMDB ID to save', true); return; }
	if(!/^\d+$/.test(val)){ setStatus('TMDB ID must be numeric', true); return; }
	try {
		const r = await fetch(U('/api/config'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ providerCheckTmdbId: val })});
		const js = await r.json();
		if(!js.success) throw new Error(js.error||'Save failed');
		setStatus('Provider check TMDB ID saved: '+val);
	} catch(e){ setStatus(e.message, true); }
}
async function saveAnimeProviderCheckTmdbId(){
	const input = document.getElementById('animeProviderCheckTmdbId');
	const button = document.getElementById('saveAnimeProviderCheckTmdbBtn');
	const val = (input ? input.value : '').trim();
	if(!/^[1-9]\d*$/.test(val)){ setStatus('Enter a positive numeric anime TMDB movie ID', true); return; }
	button.disabled = true;
	try {
		const r = await fetch(U('/api/config'), { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ animeProviderCheckTmdbId: val }) });
		const result = await r.json();
		if(!r.ok || !result.success) throw new Error(result.error || 'Save failed');
		setStatus('Anime provider check TMDB movie ID saved: '+val);
	} catch(e){ setStatus(e.message, true); }
	finally { button.disabled = false; }
}
document.addEventListener('DOMContentLoaded', ()=> {
	initTheme();
	installPreferredProxyToggles();
	attachCoreListeners();
	document.getElementById('saveMovieboxSettingsBtn')?.addEventListener('click', saveMovieboxSettings);
	document.getElementById('saveOutboundProxyOptionsBtn')?.addEventListener('click', saveOutboundProxyOptions);
	document.getElementById('saveMovieboxProxySettingsBtn')?.addEventListener('click', saveMovieboxProxySettings);
	document.getElementById('saveVidfastProxySettingsBtn')?.addEventListener('click', saveVidfastProxySettings);
	document.getElementById('saveVidyProxySettingsBtn')?.addEventListener('click', saveVidyProxySettings);
	document.getElementById('saveBingebangProxySettingsBtn')?.addEventListener('click', saveBingebangProxySettings);
	document.getElementById('saveVideasyProxySettingsBtn')?.addEventListener('click', saveVideasyProxySettings);
	document.getElementById('saveVidloveProxySettingsBtn')?.addEventListener('click', saveVidloveProxySettings);
	document.getElementById('saveSuperstreamProxySettingsBtn')?.addEventListener('click', saveSuperstreamProxySettings);
	document.getElementById('saveBowlerProxySettingsBtn')?.addEventListener('click', saveBowlerProxySettings);
	document.getElementById('saveCinesrcProxySettingsBtn')?.addEventListener('click', saveCinesrcProxySettings);
	document.getElementById('saveBarbarianProxySettingsBtn')?.addEventListener('click', saveBarbarianProxySettings);
	document.getElementById('saveFrameXTVProxySettingsBtn')?.addEventListener('click', saveFrameXTVProxySettings);
	document.getElementById('saveMinerProxySettingsBtn')?.addEventListener('click', saveMinerProxySettings);
	document.getElementById('saveTitanProxySettingsBtn')?.addEventListener('click', saveTitanProxySettings);
		document.getElementById('saveValkyrieProxySettingsBtn')?.addEventListener('click', saveValkyrieProxySettings);
		document.getElementById('saveVidrockProxySettingsBtn')?.addEventListener('click', saveVidrockProxySettings);
	document.getElementById('downloadMovieboxProxyListBtn')?.addEventListener('click', downloadMovieboxProxyList);
	document.getElementById('downloadVidfastProxyListBtn')?.addEventListener('click', downloadVidfastProxyList);
	document.getElementById('downloadVidyProxyListBtn')?.addEventListener('click', downloadVidyProxyList);
	document.getElementById('downloadBingebangProxyListBtn')?.addEventListener('click', downloadBingebangProxyList);
	document.getElementById('downloadVideasyProxyListBtn')?.addEventListener('click', downloadVideasyProxyList);
	document.getElementById('downloadVidloveProxyListBtn')?.addEventListener('click', downloadVidloveProxyList);
	document.getElementById('downloadSuperstreamProxyListBtn')?.addEventListener('click', downloadSuperstreamProxyList);
	document.getElementById('downloadBowlerProxyListBtn')?.addEventListener('click', () => downloadProviderProxyList('Bowler'));
	document.getElementById('downloadCinesrcProxyListBtn')?.addEventListener('click', () => downloadProviderProxyList('Cinesrc'));
	document.getElementById('downloadBarbarianProxyListBtn')?.addEventListener('click', () => downloadProviderProxyList('Barbarian'));
	document.getElementById('downloadFrameXTVProxyListBtn')?.addEventListener('click', () => downloadProviderProxyList('FrameXTV'));
	document.getElementById('downloadMinerProxyListBtn')?.addEventListener('click', () => downloadProviderProxyList('Miner'));
	document.getElementById('downloadTitanProxyListBtn')?.addEventListener('click', () => downloadProviderProxyList('Titan'));
		document.getElementById('downloadValkyrieProxyListBtn')?.addEventListener('click', () => downloadProviderProxyList('Valkyrie'));
		document.getElementById('downloadVidrockProxyListBtn')?.addEventListener('click', downloadVidrockProxyList);
	for(const provider of ['bowler', 'cinesrc', 'barbarian', 'framextv', 'miner', 'titan', 'valkyrie', 'vidrock']){
		document.getElementById(`${provider}ProxyEnabled`)?.addEventListener('change', event=>{
			const label = document.getElementById(`${provider}ProxyEnabledLabel`);
			label?.classList.toggle('on', event.target.checked);
			const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
			if(labelText) labelText.textContent = event.target.checked ? 'Proxy enabled' : 'Enable proxy';
		});
	}
	document.getElementById('movieboxProxyEnabled')?.addEventListener('change', event=>{
		const label = document.getElementById('movieboxProxyEnabledLabel');
		label?.classList.toggle('on', event.target.checked);
		const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
		if(labelText) labelText.textContent = event.target.checked ? 'Proxy enabled' : 'Enable proxy';
	});
	document.getElementById('videasyProxyEnabled')?.addEventListener('change', event=>{
		const label = document.getElementById('videasyProxyEnabledLabel');
		label?.classList.toggle('on', event.target.checked);
		const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
		if(labelText) labelText.textContent = event.target.checked ? 'Proxy enabled' : 'Enable proxy';
	});
	document.getElementById('vidloveProxyEnabled')?.addEventListener('change', event=>{
		const label = document.getElementById('vidloveProxyEnabledLabel');
		label?.classList.toggle('on', event.target.checked);
		const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
		if(labelText) labelText.textContent = event.target.checked ? 'Proxy enabled' : 'Enable proxy';
	});
	document.getElementById('superstreamProxyEnabled')?.addEventListener('change', event=>{
		const label = document.getElementById('superstreamProxyEnabledLabel');
		label?.classList.toggle('on', event.target.checked);
		const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
		if(labelText) labelText.textContent = event.target.checked ? 'Proxy enabled' : 'Enable proxy';
	});
	document.getElementById('vidfastProxyEnabled')?.addEventListener('change', event=>{
		const label = document.getElementById('vidfastProxyEnabledLabel');
		label?.classList.toggle('on', event.target.checked);
		const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
		if(labelText) labelText.textContent = event.target.checked ? 'Proxy enabled' : 'Enable proxy';
	});
	document.getElementById('vidyProxyEnabled')?.addEventListener('change', event=>{
		const label = document.getElementById('vidyProxyEnabledLabel');
		label?.classList.toggle('on', event.target.checked);
		const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
		if(labelText) labelText.textContent = event.target.checked ? 'Proxy enabled' : 'Enable proxy';
	});
	document.getElementById('bingebangProxyEnabled')?.addEventListener('change', event=>{
		const label = document.getElementById('bingebangProxyEnabledLabel');
		label?.classList.toggle('on', event.target.checked);
		const labelText = label?.querySelector('.moviebox-proxy-toggle__label');
		if(labelText) labelText.textContent = event.target.checked ? 'Proxy enabled' : 'Enable proxy';
	});
	bindNavigation();
	bindFastload();
	bindShellControls();
	const logoutBtn = document.getElementById('logoutBtn');
	if(logoutBtn){
		logoutBtn.addEventListener('click', async ()=>{
			try { await fetch(U('/auth/logout'),{method:'POST'}); } catch {}
			// Use replace to avoid creating extra history entry
			location.replace(U('/?loggedOut=1'));
		});
	}
	const restartBtn = document.getElementById('restartBtn');
	if(restartBtn){
		restartBtn.addEventListener('click', async ()=>{
			const ok = await openConfirmRestart();
			if(!ok) return;
			setStatus('Restarting server…');
			try {
				const r = await fetch(U('/api/restart'),{ method:'POST' });
				if(!r.ok){ const t = await r.text().catch(()=>r.statusText); throw new Error(t||('HTTP '+r.status)); }
				const restart = await r.json();
				// Server will shut down soon; start polling until it comes back
				await new Promise(resolve => setTimeout(resolve, 1000));
				const start = Date.now();
				const timeoutMs = 60_000;
				(async function poll(){
					try {
						const pr = await fetch(U('/api/health'),{ cache:'no-store', signal: AbortSignal.timeout(5000) });
						if(pr.ok){
							const health = await pr.json();
							if (health.instanceId && health.instanceId !== restart.instanceId && !health.restartPending) { location.reload(); return; }
						}
					} catch {}
					if(Date.now()-start > timeoutMs){ setStatus('Restart timed out', true); return; }
					setTimeout(poll, 1000);
				})();
			} catch(e){ setStatus('Restart failed: '+e.message, true); }
		});
	}
	reload();
	const h = location.hash.slice(1);
	navTo(h||'panel-core');
	// Revalidate session on back-forward cache navigation or visibility
	window.addEventListener('pageshow', (e)=>{
		if(e.persisted){ verifySession(); }
	});
	document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState==='visible') verifySession(); });
	// Advanced flag checkbox change -> validation
	document.getElementById('advFlags')?.addEventListener('change', (e)=>{
		if(e.target.matches('.adv-flag-item input[type="checkbox"]')) {
			validate();
		}
	});
		const rsb = document.getElementById('refreshStatusBtn');
		if(rsb) rsb.addEventListener('click', loadServerStatus);
		const rlb = document.getElementById('refreshConsoleLogsBtn');
		if(rlb) rlb.addEventListener('click', refreshConsoleLogs);
		const slb = document.getElementById('saveConsoleLogsBtn');
		if(slb) slb.addEventListener('click', saveConsoleLogsAsFile);
		const rpc = document.getElementById('runProviderChecksBtn');
	if(rpc) rpc.addEventListener('click', runProviderFunctionalChecks);
	const spc = document.getElementById('saveProviderCheckTmdbBtn');
	if(spc) spc.addEventListener('click', saveProviderCheckTmdbId);
	const animeSave = document.getElementById('saveAnimeProviderCheckTmdbBtn');
	if(animeSave) animeSave.addEventListener('click', saveAnimeProviderCheckTmdbId);
	// The Provider Map panel lives in public/provider-map.js so that a stale
	// cached index.js can never leave the panel empty. It binds its own
	// buttons; index.js only nudges it to reload.
});
function toggleSidebar(force){
	const sb = document.getElementById('sidebar');
	const showing = force !== undefined ? force : !sb.classList.contains('open');
	sb.classList.toggle('open', showing);
	const overlay = document.querySelector('.overlay');
	if(overlay) overlay.classList.toggle('show', showing);
	const burger = document.querySelector('.burger');
	if(burger){
		burger.setAttribute('aria-expanded', String(showing));
		burger.setAttribute('aria-label', showing ? 'Close navigation' : 'Open navigation');
		const icon = burger.querySelector('.bi');
		if(icon) icon.className = `bi ${showing ? 'bi-x-lg' : 'bi-list'}`;
	}
}
function validate(){
	const f = document.getElementById('cfgForm');
	const errors = [];
	const qp = document.querySelector('input[name="qualityPreset"]:checked');
	if(qp && qp.value==='custom') {
		const mq = f.elements['minQualitiesRaw'].value.trim();
		if(mq && /[\{\[]/.test(mq)) { try { JSON.parse(mq); } catch(e){ errors.push('Min Qualities invalid JSON'); markInvalid(f.elements['minQualitiesRaw']); } }
	}
	const codecPreset = document.querySelector('input[name="codecPreset"]:checked');
	if(codecPreset && codecPreset.value==='advanced') {
		const ec = f.elements['excludeCodecsRaw'].value.trim();
		if(ec && /[\{\[]/.test(ec)) { try { JSON.parse(ec); } catch(e){ errors.push('Exclude Codecs invalid JSON'); markInvalid(f.elements['excludeCodecsRaw']); } }
	}
	const p = f.elements['port'].value.trim();
	if(p) { const pn = Number(p); if(!(pn>0 && pn<=65535)) { errors.push('Port must be 1-65535'); markInvalid(f.elements['port']); } }
	const dp = f.elements['defaultProviders'].value.trim();
	if(dp && !/^[a-z0-9_,\-\s]+$/.test(dp)) { errors.push('Default Providers contains invalid chars'); markInvalid(f.elements['defaultProviders']); }
	const sum = document.getElementById('validationSummary');
	if(errors.length){ sum.textContent = errors.join(' • '); sum.classList.add('has-errors'); }
	else { sum.textContent=''; sum.classList.remove('has-errors'); }
	document.getElementById('saveBtn').disabled = errors.length>0;
	return errors.length===0;
}
function markInvalid(el){ el.classList.add('invalid'); setTimeout(()=>el.classList.remove('invalid'), 3000); }
document.addEventListener('input', (e)=>{
	if(e.target.closest('#cfgForm')) validate();
});
document.addEventListener('change', (e)=>{
	const t = e.target;
	if(t.name === 'qualityPreset') {
		const customField = document.querySelector('textarea[name="minQualitiesRaw"]');
		if(t.value === 'custom') { customField.disabled = false; } else { customField.disabled = true; customField.value=''; }
		validate();
	}
	if(t.name === 'codecPreset') {
		const ta = document.querySelector('textarea[name="excludeCodecsRaw"]');
		if(t.value==='advanced') { ta.disabled=false; if(!ta.value.trim()) ta.value = JSON.stringify({excludeDV:false,excludeHDR:false}); }
		else { ta.disabled=true; ta.value=''; }
		validate();
	}
});
const PROVIDER_CATEGORY_LABELS={movies:'Movies',tv:'Tv',movies_tv:'Movies & TV',anime:'Anime'};
function providerItemServes(item){
	try {
		const parsed=JSON.parse(decodeURIComponent(item.dataset.serves||'[]'));
		return Array.isArray(parsed)?parsed:[parsed];
	} catch { return []; }
}
function providerServesCategory(serves, category){
	const tokens=(Array.isArray(serves)?serves:[serves]).map(v=>{
		const token=String(v||'').trim().toLowerCase();
		return token==='moviestv'?'movies_tv':token;
	});
	const rawCat=String(category||'').trim().toLowerCase();
	const cat=rawCat==='moviestv'?'movies_tv':rawCat;
	const both=tokens.includes('movies_tv');
	if(cat==='movies') return tokens.includes('movies') || both;
	if(cat==='tv') return tokens.includes('tv') || both;
	if(cat==='movies_tv') return both || (tokens.includes('movies') && tokens.includes('tv'));
	return tokens.includes(cat);
}
function populateProviderCategoryFilter(items){
	const select=document.getElementById('providerCategoryFilter');
	if(!select) return;
	const current=select.value;
	const order=['movies','tv','movies_tv','anime'];
	const found=new Set();
	items.forEach(item=>{
		providerItemServes(item).forEach(v=>{
			const raw=String(v||'').trim().toLowerCase();
			const token=raw==='moviestv'?'movies_tv':raw;
			if(token) found.add(token);
		});
	});
	order.forEach(token=>found.add(token));
	select.innerHTML='';
	const all=document.createElement('option');
	all.value='';
	all.textContent='All categories';
	select.appendChild(all);
	Array.from(found).sort((a,b)=>{
		const ai=order.indexOf(a), bi=order.indexOf(b);
		return (ai===-1?order.length:ai)-(bi===-1?order.length:bi) || a.localeCompare(b);
	}).forEach(token=>{
		const option=document.createElement('option');
		option.value=token;
		option.textContent=PROVIDER_CATEGORY_LABELS[token]||token;
		select.appendChild(option);
	});
	select.value=found.has(current)?current:'';
}
function applyProviderMatrixFilter(){
	const container=document.getElementById('providerMatrix');
	const filter=document.getElementById('hideDisabledProviders');
	const categoryFilter=document.getElementById('providerCategoryFilter');
	const status=document.getElementById('providerMatrixFilterStatus');
	const empty=document.getElementById('providerMatrixEmpty');
	if(!container) return;
	const hideDisabled=!!(filter && filter.checked);
	const category=categoryFilter?categoryFilter.value:'';
	const items=Array.from(container.querySelectorAll('.pm-item'));
	let visible=0;
	let enabled=0;
	let matched=0;
	items.forEach(item=>{
		const isEnabled=item.dataset.enabled==='true';
		const column=item.closest('.col');
		const matches=!category || providerServesCategory(providerItemServes(item), category);
		if(isEnabled) enabled++;
		if(matches) matched++;
		if(column) column.hidden=(hideDisabled && !isEnabled) || !matches;
		if(matches && (!hideDisabled || isEnabled)) visible++;
	});
	if(status){
		if(category){
			const label=categoryFilter.selectedOptions && categoryFilter.selectedOptions[0]
				? categoryFilter.selectedOptions[0].textContent
				: (PROVIDER_CATEGORY_LABELS[category] || category);
			status.textContent=hideDisabled
				? `Showing ${visible} enabled in ${label}`
				: `Showing ${visible} of ${matched} in ${label}`;
		} else {
			status.textContent=hideDisabled
				? `Showing ${visible} of ${items.length} enabled providers`
				: `${items.length} providers · ${enabled} enabled`;
		}
	}
	if(empty){
		empty.hidden=visible!==0;
		if(visible===0){
			empty.textContent=category
				? (hideDisabled ? 'No enabled providers match this category.' : 'No providers match this category.')
				: (hideDisabled ? 'No enabled providers to show.' : 'No providers to show.');
		}
	}
}

async function renderProviderMatrix(merged){
	if(!merged){ try { const data = await fetchConfig(); merged = data.merged||{}; } catch { return; } }
	const container = document.getElementById('providerMatrix'); if(!container) return;
	const defaults = (merged.defaultProviders||[]).map(s=>s.toLowerCase());
	
	// Fetch available providers from API
	let availableProviders = [];
	try {
		const providersResponse = await fetch(U('/api/providers'));
		if (providersResponse.ok) {
			const providersData = await providersResponse.json();
			availableProviders = providersData.providers || [];
		}
		} catch (e) {
			console.warn('Failed to fetch providers list:', e.message);
		}

		// Create provider list with enable flags
		const providers = availableProviders.map(p => {
			const flag = `enable${p.name.charAt(0).toUpperCase() + p.name.slice(1)}Provider`;
			return [p.name, flag, p.serves || [p.category || 'movies_tv']];
		});

		container.innerHTML = providers.map(([name,flag,serves])=>{
			const enabled = merged[flag] !== false;
			const isDefault = defaults.includes(name);
			// The serves list is JSON, and JSON contains double quotes. Written
			// raw into a double-quoted HTML attribute the parser ends the
			// attribute at the first inner quote, so data-serves came back as
			// "[" and the Provider Test dialog ended up with both buttons
			// disabled. Encode it, decode it on read.
			const servesAttr = encodeURIComponent(JSON.stringify(serves));
			return `<div class="col"><div class=\"pm-item\" data-prov=\"${name}\" data-serves=\"${servesAttr}\" data-flag=\"${flag}\" data-enabled=\"${enabled}\" data-default=\"${isDefault}\">`
				+`<button type=\"button\" class=\"pm-enable btn ${enabled ? 'btn-outline-success' : 'btn-outline-danger'}\" title=\"${enabled ? 'Disable' : 'Enable'} ${name}\" aria-label=\"${enabled ? 'Disable' : 'Enable'} ${name}\" aria-pressed=\"${enabled}\" data-action=\"toggle-enable\"><i class=\"bi ${enabled ? 'bi-check' : 'bi-x'}\" aria-hidden=\"true\"></i></button>`
				+`<span class=\"pm-name\">${name}</span>`
				+`<button type=\"button\" class=\"pm-default\" title=\"Toggle Default\" data-action=\"toggle-default\">${isDefault? '★':'☆'}</button>`
				+`<button type=\"button\" class=\"pm-test btn btn-outline-primary\" title=\"Test ${name}\" aria-label=\"Test ${name}\" data-action=\"test-provider\"><i class=\"bi bi-play-circle\" aria-hidden=\"true\"></i></button>`
				+`</div></div>`;
	}).join('');
	populateProviderCategoryFilter(Array.from(container.querySelectorAll('.pm-item')));
	const hideDisabledFilter=document.getElementById('hideDisabledProviders');
	if(hideDisabledFilter && !hideDisabledFilter._bound){
		hideDisabledFilter.addEventListener('change',applyProviderMatrixFilter);
		hideDisabledFilter._bound=true;
	}
	const categoryFilter=document.getElementById('providerCategoryFilter');
	if(categoryFilter && !categoryFilter._bound){
		categoryFilter.addEventListener('change',applyProviderMatrixFilter);
		categoryFilter._bound=true;
	}
	applyProviderMatrixFilter();
	const hidden = document.querySelector('input[name="defaultProviders"]'); if(hidden) hidden.value = defaults.join(',');
	if(!container._bound){
		container.addEventListener('click', async (e)=>{
			const btn = e.target.closest('button[data-action]'); if(!btn) return;
				const item = btn.closest('.pm-item'); if(!item) return;
				const prov = item.dataset.prov; const flag = item.dataset.flag;
				if(btn.dataset.action==='test-provider'){
					let serves = [];
					try { serves = JSON.parse(decodeURIComponent(item.dataset.serves || '[]')); } catch { serves = []; }
					if(!Array.isArray(serves)) serves = [];
					openProviderTestDialog(prov, serves);
					return;
				}
				let data; try { data = await fetchConfig(); } catch(err){ setStatus('Provider fetch failed',true); return; }
			const mergedNow = data.merged||{};
			let defaultsNow = (mergedNow.defaultProviders||[]).slice();
			const patch = {};
			if(btn.dataset.action==='toggle-enable'){
				const currentlyEnabled = item.dataset.enabled==='true';
				patch[flag] = !currentlyEnabled;
				if(currentlyEnabled){ defaultsNow = defaultsNow.filter(d=>d!==prov); patch.defaultProviders = defaultsNow; }
			} else if(btn.dataset.action==='toggle-default'){
				const isDefault = item.dataset.default==='true';
				if(isDefault){ defaultsNow = defaultsNow.filter(d=>d!==prov); }
				else { if(!defaultsNow.includes(prov)) defaultsNow.push(prov); patch[flag] = true; }
				patch.defaultProviders = defaultsNow;
			}
			try {
				await fetch(U('/api/config'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)});
				const updated = await fetchConfig();
				fillForm(updated);
				renderProviderMatrix(updated.merged);
				reloadLiveOnly();
			} catch(err){ setStatus('Update failed: '+err.message,true); }
		});
		container._bound = true;
	}
}
function reloadLiveOnly(){
	fetchConfig().then(c=>{
		document.getElementById('currentCfg').textContent = JSON.stringify(c.merged||{},null,2);
		document.getElementById('overrideCfg').textContent = (c.override && Object.keys(c.override).length)? JSON.stringify(c.override,null,2):'(none)';
	}).catch(()=>{});
}

// No globals exported; all handlers bound programmatically
})();
