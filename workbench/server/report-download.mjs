export function reportDownloadDisposition(snapshot, ext = '.html') {
  const part = value => String(value || '').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '-').replace(/[. ]+$/g, '').slice(0, 60);
  const id = String(snapshot.report_id || '').replace(/[^a-zA-Z0-9-]/g, '').slice(-12) || 'snapshot';
  const scope = { native_task: '测试任务', batch: '测试批次', run: '单次运行', project_latest: '项目最新结果' }[snapshot.scope] || '测试报告';
  const date = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(snapshot.created_at || '')
    ? snapshot.created_at.slice(0, 19).replace(/[-:]/g, '') + 'Z' : '时间未记录';
  const filename = `${part(snapshot.project?.name) || '未命名项目'}-${scope}-${date}-${id}${ext}`;
  const encoded = encodeURIComponent(filename.toWellFormed()).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="report-${id}${ext}"; filename*=UTF-8''${encoded}`;
}
