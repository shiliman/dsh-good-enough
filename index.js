/**
 * dsh-good-enough —— 我觉得够好了（host 半）
 * ============================================================================
 * 问题：同一个任务修太多步以后容易过拟合——越改效果越差，但流程还在往前推。
 * 做法：在 `agent/pre-step` 里按「同一 turn 的 step 数」计数，超过阈值时给这一轮
 *       追加一条审阅提醒（user 消息），要求：
 *         1) 准备基线（git diff / 上一版文件 + 用户最初的任务描述）；
 *         2) 派一个无特化、只读的独立子代理审阅（subagent，不 fork）；
 *         3) 判断越改越差、或说不出具体修改点 → 停下并说
 *            「我觉得已经够好了，除非你能直接讲出哪里需要改而不是笼统的概念」。
 * 限制：插件只负责「提醒」，真正的审阅由模型按指令执行；v1 不自动判定结论。
 *       每个 turn 最多提醒一次；跨 turn 冷却可配，避免来回念经。
 *
 * 配置：$DSH_HOME/good-enough/config.json（设置页 http 路由或工具 good_enough_config 读写）
 * ============================================================================
 */
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'

const BUILD = 'ge-2026-12-13T22:20'
const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const HOME_DIR = path.join(DSH_HOME, 'good-enough')
const CONFIG_FILE = path.join(HOME_DIR, 'config.json')

const DEFAULT_CONFIG = Object.freeze({
  enabled: true,
  stepThreshold: 40,
  cooldownMs: 30 * 60 * 1000,
  mode: 'advise', // advise=只提醒；enforce=提醒里明确要求先审阅、不许再盲目连续改
  prompt: '',
})

const DEFAULT_PROMPT = `【审阅提醒】这个任务已经推进了 {step} 步，可能开始过拟合——继续改很可能越改越差。先停手，做一次独立审阅：

1. 准备基线：用 git diff（没有 git 就用上一版本文件与当前文件对比），连同用户最初的任务描述一起准备好。不要把你的修改思路交给审阅者。
2. 派一个全新的独立子代理审阅（subagent 工具，不要 fork、不要带父会话历史；如果配置里指定了审阅预设就指定它）：只读、对比基线，判断当前版本是「变好 / 变差 / 没变化」，并给出具体依据（文件:行号或可复现现象），拒绝笼统结论。
3. 处理结论：
   - 变差：回到基线版本，然后用这句话回应：「我觉得已经够好了，除非你能直接讲出哪里需要改而不是笼统的概念」。
   - 变好、或只有具体小问题：只修这些具体问题，修完即止，不要扩大范围。
   - 审阅者说不出具体修改点：按「变差」处理，停手并按上面那句话回应。

这一轮之后不要再做无审阅的连续修改；要改先说出具体哪一处、为什么。`

// agentId -> { turn, steps, triggeredTurn, lastTriggerAt }
const perAgent = new Map()

const TEXT_OUTPUT = {
  schema: { type: 'object', properties: {}, additionalProperties: true },
  render: (_args, value) => [{
    type: 'text',
    text: typeof value === 'string' ? value : JSON.stringify(value, null, 2),
  }],
}

function clampInt(v, lo, hi, fallback) {
  const n = Number(v)
  if (!Number.isFinite(n)) return fallback
  return Math.min(hi, Math.max(lo, Math.round(n)))
}

function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  return {
    enabled: src.enabled === undefined ? DEFAULT_CONFIG.enabled : !!src.enabled,
    stepThreshold: clampInt(src.stepThreshold, 5, 500, DEFAULT_CONFIG.stepThreshold),
    cooldownMs: clampInt(src.cooldownMs, 0, 24 * 60 * 60 * 1000, DEFAULT_CONFIG.cooldownMs),
    mode: src.mode === 'enforce' ? 'enforce' : 'advise',
    prompt: typeof src.prompt === 'string' ? src.prompt.slice(0, 4000) : '',
  }
}

async function readConfig() {
  try {
    const raw = await fsp.readFile(CONFIG_FILE, 'utf8')
    return normalizeConfig(JSON.parse(raw))
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

async function writeConfig(patch) {
  const current = await readConfig()
  const next = normalizeConfig({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) })
  await fsp.mkdir(HOME_DIR, { recursive: true })
  const tmp = CONFIG_FILE + '.tmp'
  await fsp.writeFile(tmp, JSON.stringify(next, null, 2), 'utf8')
  await fsp.rename(tmp, CONFIG_FILE)
  return next
}

async function readBody(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体太大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

function sendJson(res, code, body) {
  try {
    res.statusCode = code
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.end(JSON.stringify(body))
  } catch {
    /* 连接可能已断开 */
  }
}

export function apply(ctx) {
  // ── 核心：agent/pre-step 计数与提醒注入 ────────────────────────────────
  const disposePreStep = ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      if (!decision || decision.kind !== 'enter') return decision
      const agentId = payload && payload.agent ? String(payload.agent.id || '') : ''
      if (!agentId) return decision
      const cfg = await readConfig()
      if (!cfg.enabled) return decision

      const turn = Number(payload.turn || 0)
      const step = Number(payload.step || 0)
      let st = perAgent.get(agentId)
      if (!st) {
        st = { turn: -1, steps: 0, triggeredTurn: -1, lastTriggerAt: 0 }
        perAgent.set(agentId, st)
      }
      if (st.turn !== turn) {
        st.turn = turn
        st.steps = 0
        st.triggeredTurn = -1
      }
      if (step > st.steps) st.steps = step
      if (st.steps < cfg.stepThreshold) return decision
      if (st.triggeredTurn === turn) return decision
      const now = Date.now()
      if (now - st.lastTriggerAt < cfg.cooldownMs) return decision

      st.triggeredTurn = turn
      st.lastTriggerAt = now
      let text = (cfg.prompt && cfg.prompt.trim()) ? cfg.prompt : DEFAULT_PROMPT
      text = text.replace(/\{step\}/g, String(st.steps))
      if (cfg.mode === 'enforce') {
        text += '\n\n【强制】在完成独立审阅之前，不要再对同一处做第三轮以上的修改；拿不出具体修改点就直接停手。'
      }
      const reminder = {
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text }],
        source: { kind: 'plugin:dsh-good-enough', form: 'review-reminder' },
      }
      const messages = Array.isArray(decision.messages) ? decision.messages : []
      return { ...decision, messages: [...messages, reminder] }
    } catch {
      return decision
    }
  })

  // ── 工具：读写配置（用户说「关掉 / 阈值改 60」时直接调） ────────────────
  ctx.inject(['tools'], (toolsCtx) => {
    const tools = toolsCtx.tools
    if (!tools || typeof tools.register !== 'function') return
    const register = (spec) => {
      const def = { output: TEXT_OUTPUT, ...spec }
      try {
        toolsCtx.effect(() => tools.register(def), 'good-enough: ' + def.name)
      } catch {
        try {
          tools.register(def)
        } catch {
          /* 注册失败不阻断其它 */
        }
      }
    }
    register({
      name: 'good_enough_config',
      description: '读写「我觉得够好了」插件的配置。不给 patch 就返回当前配置；给了 patch 就改并返回新配置。字段：enabled（总开关）、stepThreshold（同一 turn 内第几步开始提醒，默认 40）、cooldownMs（两次提醒最小间隔毫秒，默认 30 分钟）、mode（advise=只提醒 / enforce=提醒里强制先审阅）、prompt（自定义审阅提醒文案，留空用内置模板）。用户说「关掉它 / 阈值改成 60」时直接调用。',
      parameters: {
        type: 'object',
        properties: {
          patch: {
            type: 'object',
            description: '要改的字段；省略=只读',
            properties: {
              enabled: { type: 'boolean' },
              stepThreshold: { type: 'number' },
              cooldownMs: { type: 'number' },
              mode: { type: 'string', enum: ['advise', 'enforce'] },
              prompt: { type: 'string' },
            },
          },
        },
      },
      execute: async (args) => {
        const patch = args && typeof args === 'object' ? args.patch : undefined
        const config = patch && typeof patch === 'object' && Object.keys(patch).length
          ? await writeConfig(patch)
          : await readConfig()
        return {
          ok: true,
          config,
          configFile: CONFIG_FILE,
          build: BUILD,
          note: '改完立即生效（下一轮 pre-step 读取）。设置页在「设置 → 我觉得够好了」。',
        }
      },
    })
  })

  // ── 设置页的配置读写路由 ──────────────────────────────────────────────
  try {
    ctx.inject(['webServer'], (wc) => {
      const server = wc.webServer
      if (!server || typeof server.register !== 'function') return
      wc.effect(() => server.register({
        kind: 'exact',
        path: '/api/good-enough/config',
        handler: async (req, res) => {
          try {
            if (req.method === 'GET') {
              const config = await readConfig()
              return sendJson(res, 200, { ok: true, config, build: BUILD, home: HOME_DIR, configFile: CONFIG_FILE })
            }
            if (req.method === 'POST') {
              const raw = await readBody(req)
              let patch = {}
              try {
                patch = raw ? JSON.parse(raw) : {}
              } catch {
                return sendJson(res, 400, { ok: false, message: '请求体不是合法 JSON' })
              }
              const config = await writeConfig(patch)
              return sendJson(res, 200, { ok: true, config, build: BUILD })
            }
            return sendJson(res, 405, { ok: false, message: '只支持 GET / POST' })
          } catch (err) {
            return sendJson(res, 500, { ok: false, message: String((err && err.message) || err) })
          }
        },
      }), 'good-enough: config route')
    })
  } catch {
    /* webServer 不可用：设置页拿不到数据，提醒本身不受影响 */
  }

  // ── 兜底清理 ──────────────────────────────────────────────────────────
  ctx.effect(() => () => {
    try {
      disposePreStep()
    } catch {
      /* 已释放 */
    }
    perAgent.clear()
  })
}

export const __test__ = {
  normalizeConfig,
  readConfig,
  writeConfig,
  DEFAULT_CONFIG,
  DEFAULT_PROMPT,
  CONFIG_FILE,
}
