import http from '@/axios/index.js'

export function mailApiHealth() {
    return http.get('/mail/health', { noMsg: true })
}

export function mailApiStats() {
    return http.post('/mail/stats', {}, { noMsg: true })
}

export function mailApiKeysList() {
    return http.post('/mail/keys/list', {})
}

export function mailApiKeysCreate(name) {
    return http.post('/mail/keys/create', { name })
}

export function mailApiKeysToggle(id, enabled) {
    return http.post('/mail/keys/toggle', { id, enabled })
}

export function mailApiKeysDelete(id) {
    return http.post('/mail/keys/delete', { id })
}

export function mailApiMailboxList() {
    return http.post('/mailbox/list', {})
}

export function mailApiMailboxClaim(payload) {
    return http.post('/mailbox/claim', payload)
}

export function mailApiMailboxCleanup(all = false) {
    return http.post('/mailbox/cleanup', { all })
}

export function mailApiRawCall(endpoint, body = {}, method = 'POST') {
    if (method === 'GET') {
        return http.get(endpoint, { noMsg: true })
    }
    return http.post(endpoint, body, { noMsg: true })
}
