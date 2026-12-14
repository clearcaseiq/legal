import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..')

export function validateReleaseReadiness({ variant, config, eas, fileExists = existsSync, readJson }) {
  const expected =
    variant === 'plaintiff'
      ? { bundleId: 'com.caseiq.client', slug: 'caseiq-client', ascId: 'REPLACE_WITH_PLAINTIFF_ASC_APP_ID' }
      : { bundleId: 'com.caseiq.attorney', slug: 'caseiq-attorney', ascId: '6773952405' }
  const errors = []
  const warnings = []
  const expo = config.expo || {}

  if (expo.ios?.bundleIdentifier !== expected.bundleId) errors.push(`iOS bundle ID must be ${expected.bundleId}`)
  if (expo.android?.package !== expected.bundleId) errors.push(`Android package must be ${expected.bundleId}`)
  if (expo.slug !== expected.slug) errors.push(`Expo slug must be ${expected.slug}`)
  if (!expo.extra?.eas?.projectId) errors.push('Expo EAS projectId is missing')

  for (const asset of [expo.icon, expo.splash?.image, expo.android?.adaptiveIcon?.foregroundImage]) {
    if (!asset || !fileExists(path.resolve(root, asset))) errors.push(`Missing release artwork: ${asset || '(unset)'}`)
    if (variant === 'plaintiff' && !String(asset || '').includes('assets/plaintiff/')) {
      errors.push(`Plaintiff artwork must not fall back to shared attorney art: ${asset || '(unset)'}`)
    }
  }

  const googleServicesPath = path.join(root, 'google-services.json')
  if (!fileExists(googleServicesPath)) {
    errors.push('google-services.json is missing')
  } else {
    const google = readJson(googleServicesPath)
    const packages = (google.client || []).map((item) => item?.client_info?.android_client_info?.package_name)
    if (!packages.includes(expected.bundleId)) errors.push(`Firebase config does not include ${expected.bundleId}`)
  }

  const profileName = variant === 'plaintiff' ? 'production-plaintiff' : 'production'
  if (!eas.build?.[profileName]) errors.push(`Missing EAS build profile ${profileName}`)
  const ascId = eas.submit?.[profileName]?.ios?.ascAppId
  if (variant === 'plaintiff') {
    if (ascId !== expected.ascId) errors.push('Keep the plaintiff ASC ID placeholder until submission is authorized')
    warnings.push('Plaintiff ASC ID is intentionally a placeholder; App Store submission is not ready or authorized.')
  } else if (ascId !== expected.ascId) {
    errors.push('Attorney ASC ID changed unexpectedly')
  }

  return { errors: [...new Set(errors)], warnings }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1'))) {
  const variant = process.argv.includes('--plaintiff') ? 'plaintiff' : 'attorney'
  process.env.APP_VARIANT = variant
  const configPath = path.join(root, 'app.config.js')
  delete require.cache[require.resolve(configPath)]
  const config = require(configPath)
  const eas = JSON.parse(readFileSync(path.join(root, 'eas.json'), 'utf8'))
  const result = validateReleaseReadiness({
    variant,
    config,
    eas,
    readJson: (file) => JSON.parse(readFileSync(file, 'utf8')),
  })
  for (const warning of result.warnings) console.warn(`WARNING: ${warning}`)
  for (const error of result.errors) console.error(`ERROR: ${error}`)
  if (result.errors.length) process.exitCode = 1
  else console.log(`${variant} mobile build configuration is release-ready.`)
}
