/**
 * dsh-good-enough —— 浏览器半端：设置 → 「我觉得够好了」
 * 机制全部在 host 半（agent/pre-step 计数 + 提醒注入）；这一页只读写 config.json。
 * client bundle 不是 ESM，是自注册脚本：window.__ModuleLoader__.load({ id, factory })。
 */
window.__ModuleLoader__.load({
  id: 'dsh-good-enough',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const API = '/api/good-enough'

    const asJson = async (res) => {
      if (res.ok) return res.json()
      const why = res.status === 401 ? '（未登录）' : res.status === 403 ? '（被宿主拦了）' : ''
      throw new Error('HTTP ' + res.status + why)
    }
    const jget = async (p) => asJson(await fetch(API + p, { credentials: 'same-origin' }))
    const jpost = async (p, body) => asJson(await fetch(API + p, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    }))

    const CSS = `
[data-ge-page]{display:flex;flex-direction:column;gap:18px;padding:2px 2px 8px;max-width:640px;}
[data-ge-sec]{display:flex;flex-direction:column;gap:8px;}
[data-ge-h]{font-size:11px;font-weight:600;letter-spacing:.04em;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-ge-row]{display:flex;align-items:center;gap:10px;}
[data-ge-grow]{flex:1;min-width:0;}
[data-ge-label]{font-size:13px;}
[data-ge-note]{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary,#9aa0a6);}
[data-ge-sw]{flex:none;width:38px;height:22px;border-radius:11px;border:0;cursor:pointer;position:relative;
  background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.35));transition:background .15s;padding:0;}
[data-ge-sw][data-on]{background:#3b82f6;}
[data-ge-sw] i{position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;
  transition:left .15s;display:block;}
[data-ge-sw][data-on] i{left:19px;}
[data-ge-input]{width:120px;box-sizing:border-box;padding:6px 9px;border-radius:8px;font-size:12px;
  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));
  background:var(--dsw-alias-bg-overlay,rgba(128,128,128,.12));color:inherit;font-family:inherit;}
[data-ge-input]:focus{outline:none;border-color:#3b82f6;}
[data-ge-select]{padding:6px 9px;border-radius:8px;font-size:12px;border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));
  background:var(--dsw-alias-bg-overlay,rgba(128,128,128,.12));color:inherit;font-family:inherit;}
[data-ge-ta]{width:100%;box-sizing:border-box;min-height:120px;padding:8px 10px;border-radius:8px;font-size:12px;
  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.14));line-height:1.5;
  background:var(--dsw-alias-bg-overlay,rgba(128,128,128,.12));color:inherit;font-family:inherit;resize:vertical;}
[data-ge-ta]:focus{outline:none;border-color:#3b82f6;}
[data-ge-btn]{padding:6px 14px;border-radius:8px;font-size:12px;cursor:pointer;
  border:1px solid var(--dsw-alias-border-l2,rgba(255,255,255,.18));
  background:var(--dsw-alias-bg-overlay,rgba(128,128,128,.12));color:inherit;font-family:inherit;}
[data-ge-btn]:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.28));}
[data-ge-btn][data-primary]{background:#3b82f6;border-color:#3b82f6;color:#fff;}
[data-ge-btn][data-primary]:hover{background:#2f6fe0;}
[data-ge-btn][disabled]{opacity:.5;cursor:default;}
[data-ge-ok]{color:#22c55e;}
[data-ge-err]{color:#ef4444;}
[data-ge-kv]{font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary,#9aa0a6);word-break:break-all;}
`

    function Panel() {
      const [cfg, setCfg] = React.useState(null)
      const [cooldownMin, setCooldownMin] = React.useState(30)
      const [note, setNote] = React.useState('')
      const [tone, setTone] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [meta, setMeta] = React.useState(null)

      const load = async () => {
        try {
          const r = await jget('/config')
          setCfg(r.config)
          setMeta(r)
          setCooldownMin(Math.round(Number(r.config.cooldownMs || 0) / 60000))
        } catch (e) {
          setNote('读取失败：' + e.message)
          setTone('err')
        }
      }

      React.useEffect(() => {
        load()
      }, [])

      const set = (k, v) => setCfg((c) => ({ ...(c || {}), [k]: v }))

      const save = async () => {
        if (!cfg) return
        setBusy(true)
        setNote('')
        try {
          const body = {
            ...cfg,
            cooldownMs: Math.max(0, Math.round(Number(cooldownMin || 0) * 60000)),
          }
          const r = await jpost('/config', body)
          setCfg(r.config)
          setCooldownMin(Math.round(Number(r.config.cooldownMs || 0) / 60000))
          setNote('已保存，下一轮 pre-step 生效')
          setTone('ok')
        } catch (e) {
          setNote('保存失败：' + e.message)
          setTone('err')
        } finally {
          setBusy(false)
        }
      }

      if (!cfg) {
        return h('div', { 'data-ge-page': '' },
          h('div', { 'data-ge-note': tone === 'err' ? { color: '#ef4444' } : undefined }, note || '加载中…'))
      }

      const enabled = !!cfg.enabled

      return h('div', { 'data-ge-page': '' },
        h('div', { 'data-ge-sec': '' },
          h('div', { 'data-ge-h': '' }, '总开关'),
          h('div', { 'data-ge-row': '' },
            h('button', {
              'data-ge-sw': '',
              'data-on': enabled ? '' : undefined,
              title: enabled ? '已开启，点击关闭' : '已关闭，点击开启',
              onClick: () => set('enabled', !enabled),
            }, h('i', null)),
            h('span', { 'data-ge-grow': '', 'data-ge-note': '' },
              enabled
                ? '已开启：同一 turn 修到阈值步数时，会提醒肥鱼先派独立子代理审阅再继续。'
                : '已关闭：不再提醒（配置仍保留）。')),
          h('div', { 'data-ge-note': '' }, '插件只在流程里加一条提醒，不自动拦截、不自动回退版本；审阅由肥鱼按要求执行。')),

        h('div', { 'data-ge-sec': '' },
          h('div', { 'data-ge-h': '' }, '触发阈值'),
          h('div', { 'data-ge-row': '' },
            h('span', { 'data-ge-label': '' }, '同一 turn 内第'),
            h('input', {
              'data-ge-input': '',
              type: 'number',
              min: 5,
              max: 500,
              value: String(cfg.stepThreshold),
              onChange: (e) => set('stepThreshold', Number(e.target.value || 0)),
            }),
            h('span', { 'data-ge-label': '' }, '步开始提醒'),
            h('span', { 'data-ge-grow': '' })),
          h('div', { 'data-ge-row': '' },
            h('span', { 'data-ge-label': '' }, '两次提醒最小间隔'),
            h('input', {
              'data-ge-input': '',
              type: 'number',
              min: 0,
              max: 1440,
              value: String(cooldownMin),
              onChange: (e) => setCooldownMin(Number(e.target.value || 0)),
            }),
            h('span', { 'data-ge-label': '' }, '分钟'),
            h('span', { 'data-ge-grow': '' })),
          h('div', { 'data-ge-note': '' }, '默认 40 步 / 30 分钟；同一个 turn 最多提醒一次，避免来回念经。')),

        h('div', { 'data-ge-sec': '' },
          h('div', { 'data-ge-h': '' }, '提醒强度'),
          h('div', { 'data-ge-row': '' },
            h('select', {
              'data-ge-select': '',
              value: cfg.mode,
              onChange: (e) => set('mode', e.target.value),
            },
              h('option', { value: 'advise' }, '建议（advise）：只提醒，由肥鱼自己判断'),
              h('option', { value: 'enforce' }, '强制（enforce）：提醒里明确要求先审阅、拿不出具体点就停手'))),
          h('div', { 'data-ge-note': '' }, '两种模式都不会自动改文件或回退版本，区别只在提醒文案的强硬程度。')),

        h('div', { 'data-ge-sec': '' },
          h('div', { 'data-ge-h': '' }, '自定义提醒文案（留空用内置模板）'),
          h('textarea', {
            'data-ge-ta': '',
            value: cfg.prompt || '',
            placeholder: '留空使用内置模板；模板里可用 {step} 表示当前步数。',
            onChange: (e) => set('prompt', e.target.value),
          }),
          h('div', { 'data-ge-note': '' }, '内置模板会要求：准备 diff 基线、派无特化只读子代理审阅、变差或说不出具体点就停手并说「我觉得已经够好了，除非你能直接讲出哪里需要改而不是笼统的概念」。')),

        h('div', { 'data-ge-row': '' },
          h('button', { 'data-ge-btn': '', 'data-primary': '', disabled: busy, onClick: save }, busy ? '保存中…' : '保存'),
          h('button', { 'data-ge-btn': '', disabled: busy, onClick: load }, '重新读取'),
          h('span', {
            'data-ge-grow': '',
            'data-ge-note': '',
            style: tone === 'ok' ? { color: '#22c55e' } : tone === 'err' ? { color: '#ef4444' } : undefined,
          }, note)),

        h('div', { 'data-ge-kv': '' },
          '配置文件：' + ((meta && meta.configFile) || '(未知)'),
          h('br'),
          '插件版本：' + ((meta && meta.build) || '(未知)')),
      )
    }

    return {
      name: 'dsh-good-enough',
      inject: ['slots'],
      apply(ctx) {
        const style = document.createElement('style')
        style.setAttribute('data-plugin-css', 'dsh-good-enough')
        style.textContent = CSS
        document.head.appendChild(style)
        ctx.effect(() => () => style.remove(), 'dsh-good-enough: 设置页样式')

        const slots = (typeof ctx.get === 'function' ? ctx.get('slots') : undefined) || ctx.slots
        if (!slots) return
        slots.inject('settings.section', () => slots.register(
          { name: 'settings.section', id: 'good-enough', order: 35, label: '我觉得够好了' },
          () => h(Panel),
        ))
      },
    }
  },
})
