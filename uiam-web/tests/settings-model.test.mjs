import assert from 'node:assert/strict'
import test from 'node:test'
import {
  SETTINGS_INDEX,
  SETTINGS_SECTIONS,
  parseSettingsSection,
  searchSettings,
  sectionLabel,
} from '../src/apps/settings/model.ts'

test('personal settings keep four sections, day-to-day first', () => {
  assert.deepEqual(
    SETTINGS_SECTIONS.map((s) => s.id),
    ['general', 'desktop', 'account', 'diagnostics'],
  )
  assert.equal(sectionLabel('desktop'), '桌面')
})

test('site is no longer part of personal settings', () => {
  assert.equal(SETTINGS_SECTIONS.some((s) => s.id === 'site'), false)
  assert.equal(SETTINGS_INDEX.some((e) => e.section === 'site'), false)
  assert.deepEqual(searchSettings('站点'), [])
  assert.deepEqual(searchSettings('图标'), [])
})

test('search is empty for blank query and matches label, keyword or section', () => {
  assert.deepEqual(searchSettings('   '), [])
  assert.ok(searchSettings('动效').some((e) => e.target === 'general.effects'))
  assert.ok(searchSettings('glass').some((e) => e.target === 'desktop.appearance'))
  assert.ok(searchSettings('审计').some((e) => e.target === 'diagnostics.identity'))
  assert.ok(searchSettings('诊断').length > 0, 'section label is searchable')
})

test('search requires every term to match and stays case-insensitive', () => {
  assert.equal(searchSettings('桌面 外观').some((e) => e.target === 'desktop.appearance'), true)
  assert.deepEqual(searchSettings('桌面 口令'), [])
  assert.ok(searchSettings('X-User-Id').some((e) => e.target === 'diagnostics.identity'))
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

test('stored section falls back to general, including the removed site section', () => {
  assert.equal(parseSettingsSection('desktop'), 'desktop')
  assert.equal(parseSettingsSection('site'), 'general')
  assert.equal(parseSettingsSection('unknown'), 'general')
  assert.equal(parseSettingsSection(null), 'general')
  assert.equal(parseSettingsSection(''), 'general')
})
