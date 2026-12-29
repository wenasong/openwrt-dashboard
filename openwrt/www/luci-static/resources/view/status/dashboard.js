'use strict';
'require view';

return view.extend({
	render: function() {
		return E('div', {
			'class': 'owrt-dash-embed',
			'style': 'margin:-12px;border-radius:10px;overflow:hidden;border:1px solid var(--border-color-medium, rgba(148,163,184,0.22));background:var(--background-color-high, #0f172a);'
		}, [
			E('div', {
				'style': 'display:flex;justify-content:space-between;align-items:center;gap:12px;padding:8px 14px;background:var(--background-color-medium, rgba(15,23,42,0.92));border-bottom:1px solid var(--border-color-medium, rgba(148,163,184,0.2));'
			}, [
				E('span', {
					'style': 'font-weight:600;font-size:13px;color:var(--text-color-high, inherit);'
				}, _('OpenWrt Dashboard')),
				E('a', {
					'href': '/dashboard/',
					'target': '_top',
					'style': 'font-size:12px;font-weight:600;color:#38bdf8;text-decoration:none;padding:4px 10px;border-radius:8px;background:rgba(56,189,248,0.14);border:1px solid rgba(56,189,248,0.28);'
				}, _('Open Standalone Fullscreen ↗'))
			]),
			E('iframe', {
				'src': '/dashboard/?embed=1',
				'style': 'width:100%;height:calc(100vh - 118px);min-height:720px;border:none;display:block;background:transparent;'
			})
		]);
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
