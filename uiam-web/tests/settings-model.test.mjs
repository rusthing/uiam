import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SITE_MODIFY_URN,
  SETTINGS_INDEX,
  SETTINGS_SECTIONS,
  SITE_TITLE_MAX,
  classifySiteIcon,
  parseSettingsSection,
  searchSettings,
  sectionLabel,
  siteCapabilityFromUrns,
  siteDraftChanged,
  validateSiteIcon,
  validateSiteTitle,
} from '../src/apps/settings/model.ts'

const PRESETS = ['gateway', 'grid']

test('section order puts day-to-day settings first and global site change later', () => {
  assert.deepEqual(
    SETTINGS_SECTIONS.map((s) => s.id),
    ['general', 'desktop', 'site', 'account', 'diagnostics'],
  )
  assert.equal(sectionLabel('site'), '站点')
})

test('search is empty for blank query and matches label, keyword or section', () => {
  assert.deepEqual(searchSettings('   '), [])
  assert.ok(searchSettings('图标').some((e) => e.target === 'site.icon'))
  assert.ok(searchSettings('glass').some((e) => e.target === 'desktop.appearance'))
  assert.ok(searchSettings('审计').some((e) => e.target === 'diagnostics.identity'))
  assert.ok(searchSettings('诊断').length > 0, 'section label is searchable')
})

test('search requires every term to match and stays case-insensitive', () => {
  assert.equal(searchSettings('站点 标题').some((e) => e.target === 'site.title'), true)
  assert.deepEqual(searchSettings('站点 口令'), [])
  assert.ok(searchSettings('LOGO').some((e) => e.target === 'site.icon'))
})

test('every index entry points at a known section and unique target', () => {
  const ids = new Set(SETTINGS_SECTIONS.map((s) => s.id))
  const targets = new Set()
  for (const entry of SETTINGS_INDEX) {
    assert.ok(ids.has(entry.section), `${entry.target} has unknown section`)
    assert.equal(targets.has(entry.target), false, `${entry.target} duplicated`)
    targets.add(entry.target)
  }
})

test('site title validation trims, caps length and rejects control characters', () => {
  assert.equal(validateSiteTitle('  统一门户  '), null)
  assert.equal(validateSiteTitle('   '), '站点标题不能为空')
  assert.equal(validateSiteTitle('x'.repeat(SITE_TITLE_MAX)), null)
  assert.match(validateSiteTitle('x'.repeat(SITE_TITLE_MAX + 1)), /不能超过/)
  assert.match(validateSiteTitle('门\u0000户'), /控制字符/)
})

test('site icon classification separates presets, uploads, remote and unsafe values', () => {
  assert.equal(classifySiteIcon('gateway', PRESETS), 'preset')
  assert.equal(classifySiteIcon('/oss/file/preview/2026/ab.png', PRESETS), 'upload')
  assert.equal(classifySiteIcon('/oss-rs-svr/oss/file/preview/2026/ab.png', PRESETS), 'upload')
  assert.equal(classifySiteIcon('https://cdn.example.com/a.png', PRESETS), 'remote')
  assert.equal(classifySiteIcon('/static/icon.png', PRESETS), 'path')
  assert.equal(classifySiteIcon('javascript:alert(1)', PRESETS), 'invalid')
  assert.equal(classifySiteIcon('data:image/svg+xml,<svg/>', PRESETS), 'invalid')
  assert.equal(classifySiteIcon('//evil.example.com/a.png', PRESETS), 'invalid')
  assert.equal(classifySiteIcon('relative/a.png', PRESETS), 'invalid')
  assert.equal(classifySiteIcon('   ', PRESETS), 'invalid')
})

test('site icon validation returns readable messages', () => {
  assert.equal(validateSiteIcon('https://cdn.example.com/a.png', PRESETS), null)
  assert.match(validateSiteIcon('', PRESETS), /请选择/)
  assert.match(validateSiteIcon('javascript:alert(1)', PRESETS), /图标地址无效/)
})

test('site capability fails open when permission context is unavailable', () => {
  assert.deepEqual(siteCapabilityFromUrns(null), { known: false, canView: true, canModify: true })
  assert.deepEqual(siteCapabilityFromUrns(undefined), { known: false, canView: true, canModify: true })
})

test('site capability is read-only without the modify urn', () => {
  const readonly = siteCapabilityFromUrns(['GET:/uiam/site/public', 'GET:/adm/auth/me'])
  assert.equal(readonly.known, true)
  assert.equal(readonly.canModify, false)
  const editable = siteCapabilityFromUrns([SITE_MODIFY_URN])
  assert.equal(editable.canModify, true)
})

test('draft change ignores surrounding whitespace but not content', () => {
  const saved = { name: '统一门户', icon: 'gateway' }
  assert.equal(siteDraftChanged(saved, { name: ' 统一门户 ', icon: 'gateway' }), false)
  assert.equal(siteDraftChanged(saved, { name: '统一门户', icon: 'grid' }), true)
  assert.equal(siteDraftChanged(saved, { name: '新的门户', icon: 'gateway' }), true)
})

test('stored section falls back to general for unknown values', () => {
  assert.equal(parseSettingsSection('site'), 'site')
  assert.equal(parseSettingsSection('unknown'), 'general')
  assert.equal(parseSettingsSection(null), 'general')
  assert.equal(parseSettingsSection(''), 'general')
})
