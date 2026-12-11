// Creates a partner (e.g. AbSTopiq) and prints its secret ONCE. Only a
// SHA-256 hash is stored, so a lost secret can't be recovered — run with
// --rotate to replace it (the old one stops working at once).
//
// Requires migration 0008_partner_connector.sql.
//
// Usage:
//   node scripts/create_partner.mjs <slug> "<Display name>"
//   node scripts/create_partner.mjs <slug> --rotate

import { createClient } from '@supabase/supabase-js'
import { createHash, randomBytes } from 'crypto'
import { readFileSync } from 'fs'

const env = Object.fromEntries(
  readFileSync(new URL('../.env.local', import.meta.url), 'utf-8')
    .split(/\r?\n/)
    .filter((l) => l.includes('='))
    .map((l) => {
      const idx = l.indexOf('=')
      return [l.slice(0, idx).trim(), l.slice(idx + 1).trim()]
    })
)

const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY)

// Must match app/lib/partnerAuth.js
const secret = 'mcpk_' + randomBytes(32).toString('base64url')
const secretHash = createHash('sha256').update(secret).digest('hex')

const [slug, nameOrFlag] = process.argv.slice(2)
if (!slug || !/^[a-z0-9-]{2,40}$/.test(slug) || !nameOrFlag) {
  console.error('Usage: node scripts/create_partner.mjs <slug> "<Display name>" | --rotate')
  process.exit(1)
}

const { data, error } = nameOrFlag === '--rotate'
  ? await supabase.from('partners').update({ secret_hash: secretHash }).eq('slug', slug).select('id, slug, name').single()
  : await supabase.from('partners').insert({ slug, name: nameOrFlag, secret_hash: secretHash }).select('id, slug, name').single()

if (error) {
  console.error(`Failed: ${error.message}`)
  process.exit(1)
}

console.log(`Partner ${data.name} (${data.slug}) ${nameOrFlag === '--rotate' ? 'secret rotated' : 'created'}.`)
console.log('Secret (shown once — give it to the partner over a secure channel):')
console.log(secret)
