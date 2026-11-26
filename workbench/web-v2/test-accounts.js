// Read only actor instructions. Tenant names in a list of expected rows are not actors.
export function caseAccountPlan(content) {
  const slots = new Map(), fresh = [];
  const add = (text, expected, step) => {
    const clean = String(text || '').trim();
    if (!clean || /(?:无需|不需要|不用)登录/.test(clean)) return;
    const login = /(?:登录|登入|切换(?:到|为|至)|log\s*in|sign\s*in|switch\s+to)/i;
    // A hand-off can name the acting user without asking them to log in again.
    const actingAs = clean.match(/^(?:以|使用|由)\s*(.{1,90}?)\s*(?:身份|视角)(?:进入|打开|查看|操作|提交|审核|审批|访问|，|,)/) ||
      clean.match(/^由\s*(.{1,60}?(?:账号|用户|管理员|审核员|操作员|申请人|审批人)[\w@.-]*)\s*(?:提交|审核|审批|确认)/);
    if (!login.test(clean) && !actingAs) return;
    if (/(?:无法|不能|禁止|拒绝|失败|不允许).{0,10}(?:登录|访问)|登录.{0,12}(?:被拒|失败|不成功)|(?:提示|因).{0,10}(?:禁用|停用)|invalid credentials|login fails/i.test(expected || '')) {
      fresh.push(step); return;
    }
    const prefix = clean.split(login)[0].replace(/^(?:\d+[.、]\s*|请|使用|以|用|通过|退出[^，。]*[，。]\s*)+/g, '').trim();
    const after = clean.match(/(?:log\s*in\s+as|sign\s*in\s+as|switch\s+to|切换(?:到|为|至))\s*([^，。；,;]+)/i)?.[1];
    const actor = (actingAs?.[1] || after || prefix).replace(/(?:可|已|能|可以)$/u,'').trim();
    if (!actor || /(?:按钮|输入框|登录页|密码框|入口)$/.test(actor)) return;
    if (!actingAs && !after && !/(?:以|使用|用|账号|账户|用户|管理|租户|角色|登录为|登入为)/.test(clean) && !/^[A-Za-z][\w@.-]*$/.test(actor)) return;
    const identifiers = actor.match(/[\w@.-]*[a-zA-Z0-9][\w@.-]*/g) || [];
    const account = identifiers.at(-1);
    if (!account && !actingAs && !/(?:账号|账户|用户|租户|管理员|角色|会员|操作员|审核员)/.test(actor)) return;
    const key = account || actor;
    if (!slots.has(key)) slots.set(key, { key, account: account || null, label: actor, steps: [] });
    slots.get(key).steps.push(step);
  };
  for (const step of content?.steps || []) add(step.action, step.expected, step.order);
  if (!slots.size && !fresh.length) for (const line of String(content?.preconditions || '').split(/[\n；;]/)) add(line, '', 0);
  return { slots: [...slots.values()], fresh };
}

export function selectedAccountPlan(items) {
  const byKey = new Map();
  for (const item of items) {
    for (const slot of caseAccountPlan(item.content).slots) {
      if (!byKey.has(slot.key)) byKey.set(slot.key, { ...slot, cases: [] });
      byKey.get(slot.key).cases.push(item.external_id);
    }
  }
  return [...byKey.values()];
}
