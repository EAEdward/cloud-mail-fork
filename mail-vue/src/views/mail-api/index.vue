<template>
  <div class="mail-api-container">
    <div class="loading" :class="firstLoading ? 'loading-show' : 'loading-hide'">
      <loading />
    </div>
    <el-scrollbar class="scroll" v-if="!firstLoading">
      <div class="scroll-body">
        <!-- Header Bar -->
        <div class="page-header">
          <div class="header-left">
            <span class="page-title">Mail API 管理</span>
            <el-tag v-if="health?.version" size="small" type="primary" effect="plain">
              v{{ health.version }}
            </el-tag>
            <el-tag size="small" :type="health?.d1?.ok ? 'success' : 'danger'" effect="light">
              {{ health?.d1?.ok ? 'Edge Online' : 'Offline' }}
            </el-tag>
          </div>
          <div class="header-actions">
            <el-button size="small" :loading="refreshing" @click="loadAll(false)">
              <Icon icon="material-symbols:refresh-rounded" width="16" height="16" style="margin-right: 4px" />
              刷新状态
            </el-button>
            <el-button size="small" type="primary" plain @click="openOpenApi">
              <Icon icon="fluent:document-text-20-regular" width="16" height="16" style="margin-right: 4px" />
              打开 OpenAPI 文档
            </el-button>
          </div>
        </div>

        <!-- Row 1: Health & Stats Overview -->
        <div class="settings-card">
          <div class="card-title">服务健康 &amp; 统计总览</div>
          <div class="card-body">
            <div class="health-tags">
              <el-tag :type="health?.d1?.ok ? 'success' : 'danger'" effect="plain">
                D1: {{ health?.d1?.ok ? `正常 (${health.d1.emails ?? 0} 封 / 最新 #${health.d1.newestId ?? '-'})` : '异常' }}
              </el-tag>
              <el-tag :type="health?.r2 ? 'success' : 'danger'" effect="plain">
                R2: {{ health?.r2 ? '正常' : '未绑定' }}
              </el-tag>
              <el-tag :type="health?.kv ? 'success' : 'danger'" effect="plain">
                KV: {{ health?.kv ? '正常' : '异常' }}
              </el-tag>
              <el-tag :type="health?.resend ? 'success' : 'warning'" effect="plain">
                Resend: {{ health?.resend ? '已配置' : '未配置' }}
              </el-tag>
              <el-tag v-if="health?.defaultFrom" type="info" effect="plain">
                默认发件: {{ health.defaultFrom }}
              </el-tag>
            </div>
            <div v-if="domains.length" class="domain-row">
              <span class="sub-label">托管域名：</span>
              <el-tag v-for="d in domains" :key="d" size="small" effect="light" class="domain-tag">
                @{{ d }}
              </el-tag>
            </div>
            <div class="kpi-grid">
              <div class="kpi-box">
                <div class="kpi-label">邮件总量</div>
                <div class="kpi-value">{{ stats?.total ?? 0 }}</div>
              </div>
              <div class="kpi-box">
                <div class="kpi-label">今日新增</div>
                <div class="kpi-value">{{ stats?.today ?? 0 }}</div>
              </div>
              <div class="kpi-box">
                <div class="kpi-label">未读邮件</div>
                <div class="kpi-value">{{ stats?.unread ?? 0 }}</div>
              </div>
              <div class="kpi-box">
                <div class="kpi-label">附件总计</div>
                <div class="kpi-value">
                  {{ stats?.attachments?.count ?? 0 }}
                  <span class="kpi-unit">/ {{ formatBytes(stats?.attachments?.bytes || 0) }}</span>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Row 2: API Key Management -->
        <div class="settings-card">
          <div class="card-title card-title-flex">
            <div class="title-with-badge">
              <span>API Key 管理</span>
              <el-tag
                size="small"
                :type="keysInfo.masterConfigured ? 'success' : 'warning'"
                effect="light"
              >
                Master API_KEY (环境变量): {{ keysInfo.masterConfigured ? '已配置' : '未配置' }}
              </el-tag>
            </div>
            <el-button size="small" type="primary" @click="openCreateKey">
              <Icon icon="material-symbols:add-rounded" width="16" height="16" style="margin-right: 4px" />
              新建 API Key
            </el-button>
          </div>
          <div class="card-body">
            <el-table :data="keysInfo.list" style="width: 100%" empty-text="暂无子 API Key，点击右上角「新建 API Key」生成">
              <el-table-column prop="name" label="名称" min-width="140" />
              <el-table-column label="前缀" min-width="140">
                <template #default="{ row }">
                  <code class="mono-code">{{ row.prefix }}…</code>
                </template>
              </el-table-column>
              <el-table-column label="状态" width="100">
                <template #default="{ row }">
                  <el-switch
                    :model-value="row.enabled"
                    :loading="togglingKeyId === row.id"
                    @change="(val) => handleToggleKey(row, val)"
                  />
                </template>
              </el-table-column>
              <el-table-column prop="createdAt" label="创建时间" min-width="160" />
              <el-table-column label="最近使用" min-width="160">
                <template #default="{ row }">
                  <span>{{ row.lastUsedAt || '从未' }}</span>
                </template>
              </el-table-column>
              <el-table-column label="操作" width="90" fixed="right">
                <template #default="{ row }">
                  <el-popconfirm
                    title="确定删除该 API Key？使用它的客户端将立即失效。"
                    confirm-button-text="删除"
                    cancel-button-text="取消"
                    @confirm="handleDeleteKey(row)"
                  >
                    <template #reference>
                      <el-button link type="danger" size="small">删除</el-button>
                    </template>
                  </el-popconfirm>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </div>

        <!-- Row 3: Oneshot Mailbox & Mailboxes Overview -->
        <div class="settings-card">
          <div class="card-title card-title-flex">
            <span>一次性邮箱 &amp; 邮箱快览（{{ mailboxes.length }}）</span>
            <div class="title-actions">
              <el-button size="small" type="primary" plain @click="openClaimDialog">
                <Icon icon="material-symbols:add-rounded" width="16" height="16" style="margin-right: 4px" />
                新建一次性邮箱
              </el-button>
              <el-popconfirm
                title="清理所有已过期的一次性邮箱（含 R2 附件）？"
                confirm-button-text="清理"
                cancel-button-text="取消"
                @confirm="handleCleanupOneshot"
              >
                <template #reference>
                  <el-button size="small" type="warning" plain :loading="cleaningUp">
                    清理过期一次性邮箱
                  </el-button>
                </template>
              </el-popconfirm>
            </div>
          </div>
          <div class="card-body">
            <el-table :data="mailboxes" max-height="320" style="width: 100%" empty-text="暂无邮箱">
              <el-table-column label="邮箱地址" min-width="230">
                <template #default="{ row }">
                  <div class="email-cell">
                    <span class="mono-text">{{ row.email }}</span>
                    <el-tag v-if="row.oneshot" size="small" type="warning" effect="plain">一次性</el-tag>
                  </div>
                </template>
              </el-table-column>
              <el-table-column prop="total" label="收件数" width="90" />
              <el-table-column prop="unread" label="未读数" width="90" />
              <el-table-column label="最新邮件时间" min-width="170">
                <template #default="{ row }">
                  <span>{{ row.latestEmailTime || '-' }}</span>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </div>

        <!-- Row 4: Online Tester & Integration Snippet -->
        <div class="bottom-grid">
          <div class="settings-card">
            <div class="card-title card-title-flex">
              <span>接口在线调试</span>
              <div class="tester-controls">
                <el-select v-model="selectedPreset" size="small" style="width: 190px" @change="applyPreset">
                  <el-option
                    v-for="p in testerPresets"
                    :key="p.value"
                    :label="p.label"
                    :value="p.value"
                  />
                </el-select>
                <el-button size="small" type="primary" :loading="testing" @click="runTester">
                  发送测试
                </el-button>
              </div>
            </div>
            <div class="card-body">
              <el-input
                v-model="testerBody"
                type="textarea"
                :rows="5"
                placeholder='{"size": 5}'
                class="mono-textarea"
              />
              <pre v-if="testerResult" class="json-output">{{ testerResult }}</pre>
            </div>
          </div>

          <div class="settings-card">
            <div class="card-title card-title-flex">
              <span>接入示例</span>
              <el-button size="small" plain @click="copyText(curlExample, '已复制 curl 示例')">
                复制示例
              </el-button>
            </div>
            <div class="card-body">
              <div class="snippet-meta">
                <div><span class="sub-label">Base URL：</span><code class="mono-code">{{ apiOrigin }}</code></div>
                <div><span class="sub-label">Auth Header：</span><code class="mono-code">Authorization: Bearer &lt;YOUR_API_KEY&gt;</code></div>
              </div>
              <pre class="json-output">{{ curlExample }}</pre>
            </div>
          </div>
        </div>
      </div>
    </el-scrollbar>

    <!-- Create API Key Dialog -->
    <el-dialog v-model="createKeyVisible" title="新建 API Key" width="460px" destroy-on-close>
      <template v-if="!createdKeyInfo">
        <el-form label-position="top" @submit.prevent="submitCreateKey">
          <el-form-item label="Key 名称（便于区分调用方）">
            <el-input
              v-model="newKeyName"
              maxlength="60"
              show-word-limit
              placeholder="例如：DaMail / Hermes / 自动化脚本"
              @keyup.enter="submitCreateKey"
            />
          </el-form-item>
        </el-form>
      </template>
      <template v-else>
        <el-alert
          type="warning"
          :closable="false"
          show-icon
          title="明文 API Key 仅展示这一次，请立即复制保存！"
          style="margin-bottom: 14px"
        />
        <div class="secret-box">
          <code class="secret-code">{{ createdKeyInfo.key }}</code>
          <el-button type="primary" size="small" @click="copyText(createdKeyInfo.key, 'API Key 已复制')">
            复制
          </el-button>
        </div>
        <div class="secret-hint">名称：{{ createdKeyInfo.name }}（前缀：{{ createdKeyInfo.prefix }}…）</div>
      </template>
      <template #footer>
        <template v-if="!createdKeyInfo">
          <el-button @click="createKeyVisible = false">取消</el-button>
          <el-button type="primary" :loading="creatingKey" @click="submitCreateKey">创建</el-button>
        </template>
        <template v-else>
          <el-button type="primary" @click="createKeyVisible = false">我已保存</el-button>
        </template>
      </template>
    </el-dialog>

    <!-- Claim Oneshot Mailbox Dialog -->
    <el-dialog v-model="claimVisible" title="新建一次性邮箱" width="460px" destroy-on-close>
      <template v-if="!claimedMailbox">
        <el-form label-position="top">
          <el-form-item label="前缀（可选，留空自动随机）">
            <el-input v-model="claimForm.prefix" placeholder="例如：verify01" />
          </el-form-item>
          <el-form-item label="域名">
            <el-select v-model="claimForm.domain" style="width: 100%">
              <el-option v-for="d in domains" :key="d" :label="`@${d}`" :value="d" />
            </el-select>
          </el-form-item>
          <el-form-item label="有效期（小时）">
            <el-input-number v-model="claimForm.ttl" :min="1" :max="168" />
          </el-form-item>
        </el-form>
      </template>
      <template v-else>
        <el-alert
          type="success"
          :closable="false"
          show-icon
          title="一次性邮箱已创建，可直接用于收验证码或网页登录"
          style="margin-bottom: 14px"
        />
        <div class="secret-row">
          <span class="sub-label">邮箱：</span>
          <code class="mono-code">{{ claimedMailbox.email }}</code>
          <el-button size="small" link type="primary" @click="copyText(claimedMailbox.email, '邮箱已复制')">复制</el-button>
        </div>
        <div class="secret-row">
          <span class="sub-label">密码：</span>
          <code class="mono-code">{{ claimedMailbox.password }}</code>
          <el-button size="small" link type="primary" @click="copyText(claimedMailbox.password, '密码已复制')">复制</el-button>
        </div>
        <div class="secret-hint">有效期：{{ claimedMailbox.ttlHours }} 小时，sinceId：{{ claimedMailbox.sinceId }}</div>
      </template>
      <template #footer>
        <template v-if="!claimedMailbox">
          <el-button @click="claimVisible = false">取消</el-button>
          <el-button type="primary" :loading="claiming" @click="submitClaim">创建</el-button>
        </template>
        <template v-else>
          <el-button type="primary" @click="claimVisible = false">完成</el-button>
        </template>
      </template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref } from 'vue'
import { Icon } from '@iconify/vue'
import loading from '@/components/loading/index.vue'
import {
  mailApiHealth,
  mailApiKeysCreate,
  mailApiKeysDelete,
  mailApiKeysList,
  mailApiKeysToggle,
  mailApiMailboxClaim,
  mailApiMailboxCleanup,
  mailApiMailboxList,
  mailApiRawCall,
  mailApiStats,
} from '@/request/mail-api.js'

const firstLoading = ref(true)
const refreshing = ref(false)
const health = ref(null)
const stats = ref(null)
const keysInfo = reactive({ masterConfigured: false, total: 0, list: [] })
const mailboxes = ref([])
const togglingKeyId = ref('')
const cleaningUp = ref(false)

const createKeyVisible = ref(false)
const newKeyName = ref('')
const creatingKey = ref(false)
const createdKeyInfo = ref(null)

const claimVisible = ref(false)
const claiming = ref(false)
const claimedMailbox = ref(null)
const claimForm = reactive({ prefix: '', domain: '', ttl: 2 })

const testerPresets = [
  { label: 'POST /mail/list', value: '/mail/list', body: '{\n  "size": 3,\n  "withAttachments": true\n}' },
  { label: 'POST /mail/states', value: '/mail/states', body: '{\n  "limit": 10\n}' },
  { label: 'POST /mail/codes', value: '/mail/codes', body: '{\n  "hours": 24,\n  "size": 10\n}' },
  { label: 'POST /mail/stats', value: '/mail/stats', body: '{}' },
  { label: 'POST /mailbox/list', value: '/mailbox/list', body: '{}' },
  {
    label: 'POST /mail/send',
    value: '/mail/send',
    body: '{\n  "to": "target@example.com",\n  "subject": "Test from CloudMail API",\n  "text": "Hello!"\n}',
  },
]
const selectedPreset = ref('/mail/list')
const testerBody = ref(testerPresets[0].body)
const testing = ref(false)
const testerResult = ref('')

const domains = computed(() => {
  if (Array.isArray(health.value?.domains) && health.value.domains.length) return health.value.domains
  if (Array.isArray(stats.value?.domains) && stats.value.domains.length) return stats.value.domains
  return []
})

const apiOrigin = computed(() => {
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin
  return 'https://cloudmail.example.com'
})

const curlExample = computed(
  () => `curl -X POST ${apiOrigin.value}/api/mail/states \\
  -H "Authorization: Bearer <YOUR_API_KEY>" \\
  -H "Content-Type: application/json" \\
  -d '{"limit": 20}'`
)

function formatBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

async function copyText(text, successMsg = '已复制') {
  try {
    await navigator.clipboard.writeText(String(text || ''))
    ElMessage.success(successMsg)
  } catch {
    const el = document.createElement('textarea')
    el.value = String(text || '')
    document.body.appendChild(el)
    el.select()
    document.execCommand('copy')
    document.body.removeChild(el)
    ElMessage.success(successMsg)
  }
}

function openOpenApi() {
  window.open('/api/mail/openapi.json', '_blank', 'noopener,noreferrer')
}

async function loadAll(initial = false) {
  if (initial) firstLoading.value = true
  else refreshing.value = true
  try {
    const [h, s, k, mb] = await Promise.allSettled([
      mailApiHealth(),
      mailApiStats(),
      mailApiKeysList(),
      mailApiMailboxList(),
    ])
    if (h.status === 'fulfilled') health.value = h.value
    if (s.status === 'fulfilled') stats.value = s.value
    if (k.status === 'fulfilled' && k.value) {
      keysInfo.masterConfigured = !!k.value.masterConfigured
      keysInfo.total = k.value.total || 0
      keysInfo.list = Array.isArray(k.value.list) ? k.value.list : []
    }
    if (mb.status === 'fulfilled' && mb.value) {
      mailboxes.value = Array.isArray(mb.value.list) ? mb.value.list : []
    }
    if (!claimForm.domain && domains.value.length) {
      claimForm.domain = domains.value[0]
    }
  } finally {
    firstLoading.value = false
    refreshing.value = false
  }
}

function openCreateKey() {
  newKeyName.value = ''
  createdKeyInfo.value = null
  createKeyVisible.value = true
}

async function submitCreateKey() {
  const name = newKeyName.value.trim()
  if (!name) {
    ElMessage.warning('请输入 Key 名称')
    return
  }
  creatingKey.value = true
  try {
    const res = await mailApiKeysCreate(name)
    createdKeyInfo.value = res
    ElMessage.success('API Key 创建成功')
    await refreshKeys()
  } finally {
    creatingKey.value = false
  }
}

async function refreshKeys() {
  const k = await mailApiKeysList()
  keysInfo.masterConfigured = !!k.masterConfigured
  keysInfo.total = k.total || 0
  keysInfo.list = Array.isArray(k.list) ? k.list : []
}

async function handleToggleKey(row, enabled) {
  togglingKeyId.value = row.id
  try {
    await mailApiKeysToggle(row.id, !!enabled)
    row.enabled = !!enabled
    ElMessage.success(enabled ? '已启用' : '已禁用')
  } finally {
    togglingKeyId.value = ''
  }
}

async function handleDeleteKey(row) {
  await mailApiKeysDelete(row.id)
  ElMessage.success('已删除')
  await refreshKeys()
}

function openClaimDialog() {
  claimedMailbox.value = null
  claimForm.prefix = ''
  claimForm.ttl = 2
  if (domains.value.length && !domains.value.includes(claimForm.domain)) {
    claimForm.domain = domains.value[0]
  }
  claimVisible.value = true
}

async function submitClaim() {
  claiming.value = true
  try {
    const payload = { ttl: claimForm.ttl }
    if (claimForm.prefix.trim()) payload.prefix = claimForm.prefix.trim()
    if (claimForm.domain) payload.domain = claimForm.domain
    claimedMailbox.value = await mailApiMailboxClaim(payload)
    ElMessage.success('一次性邮箱已创建')
    const mb = await mailApiMailboxList()
    mailboxes.value = Array.isArray(mb.list) ? mb.list : []
  } finally {
    claiming.value = false
  }
}

async function handleCleanupOneshot() {
  cleaningUp.value = true
  try {
    const res = await mailApiMailboxCleanup(false)
    ElMessage.success(`已扫描 ${res.scanned} 个，清理 ${res.removed} 个过期邮箱`)
    const mb = await mailApiMailboxList()
    mailboxes.value = Array.isArray(mb.list) ? mb.list : []
  } finally {
    cleaningUp.value = false
  }
}

function applyPreset(val) {
  const found = testerPresets.find((p) => p.value === val)
  if (found) testerBody.value = found.body
  testerResult.value = ''
}

async function runTester() {
  let body = {}
  try {
    body = testerBody.value.trim() ? JSON.parse(testerBody.value) : {}
  } catch (e) {
    ElMessage.error(`JSON 解析失败: ${e.message}`)
    return
  }
  testing.value = true
  testerResult.value = ''
  try {
    const data = await mailApiRawCall(selectedPreset.value, body, 'POST')
    testerResult.value = JSON.stringify({ code: 200, message: 'success', data }, null, 2)
  } catch (e) {
    testerResult.value = JSON.stringify(e?.response?.data || e, null, 2)
  } finally {
    testing.value = false
  }
}

onMounted(() => {
  loadAll(true)
})
</script>

<style scoped lang="scss">
.mail-api-container {
  height: 100%;
  overflow: hidden;
  background: var(--el-bg-color-page);
  position: relative;
}

.loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 10;
  background: var(--el-bg-color-page);
  transition: opacity 0.25s ease;
}

.loading-show {
  opacity: 1;
}

.loading-hide {
  opacity: 0;
  pointer-events: none;
}

.scroll {
  height: 100%;
}

.scroll-body {
  padding: 18px 20px 32px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 1280px;
}

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.page-title {
  font-size: 20px;
  font-weight: 700;
  color: var(--el-text-color-primary);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.settings-card {
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  overflow: hidden;
}

.card-title {
  padding: 12px 16px;
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  border-bottom: 1px solid var(--el-border-color-lighter);
}

.card-title-flex {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px;
}

.title-with-badge,
.title-actions,
.tester-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.card-body {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.health-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.domain-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.sub-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
}

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.kpi-box {
  padding: 12px 14px;
  border-radius: 8px;
  background: var(--el-fill-color-lighter);
  border: 1px solid var(--el-border-color-extra-light);
}

.kpi-label {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}

.kpi-value {
  font-size: 22px;
  font-weight: 700;
  color: var(--el-text-color-primary);
}

.kpi-unit {
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-secondary);
}

.bottom-grid {
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: 16px;
}

.email-cell {
  display: flex;
  align-items: center;
  gap: 8px;
}

.mono-text,
.mono-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
}

.mono-code {
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
}

.mono-textarea :deep(textarea) {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
}

.json-output {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--el-fill-color-darker);
  color: var(--el-text-color-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  overflow: auto;
  max-height: 260px;
  white-space: pre-wrap;
  word-break: break-all;
}

.snippet-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.secret-box {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  background: var(--el-fill-color-light);
  border: 1px dashed var(--el-color-warning);
}

.secret-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 13px;
  word-break: break-all;
  color: var(--el-text-color-primary);
}

.secret-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}

.secret-hint {
  margin-top: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

@media (max-width: 960px) {
  .kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .bottom-grid {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 600px) {
  .scroll-body {
    padding: 12px 10px 24px;
  }
}
</style>
