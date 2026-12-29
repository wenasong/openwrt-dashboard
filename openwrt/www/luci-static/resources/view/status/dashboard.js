'use strict';
'require view';

return view.extend({
	render: function() {
		return E('div', { 'style': 'margin:-12px;position:relative;' }, [
			E('div', {
				'style': 'display:flex;justify-content:space-between;align-items:center;padding:10px 16px;background:rgba(255,255,255,0.88);border-bottom:1px solid rgba(15,23,42,0.08);'
			}, [
				E('span', { 'style': 'font-weight:600;font-size:13px;color:#0f172a;' }, _('OpenWrt Dashboard')),
				E('a', {
					'href': '/dashboard/',
					'target': '_blank',
					'rel': 'noreferrer',
					'style': 'font-size:12px;font-weight:600;color:#0284c7;text-decoration:none;padding:4px 10px;border-radius:8px;background:rgba(14,165,233,0.1);'
				}, _('Open Fullscreen ↗'))
			]),
			E('iframe', {
				'src': '/dashboard/',
				'style': 'width:100%;height:calc(100vh - 110px);min-height:740px;border:none;display:block;background:#eef2f7;'
			})
		]);
	},
	handleSaveApply: null,
	handleSave: null,
	handleReset: null
});
