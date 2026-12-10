import { describe, expect, it } from 'vitest'
import { openSection } from '../src/lib/route'

const here = () => location.pathname + location.search

// 从哪个账号的编辑器进后台，后台就停在哪个账号；后台换页账号跟着走；回编辑器回到离开时那个账号。
describe('进后台、换页、回到排版都带着当前账号', () => {
  it('从 FoodTalks 编辑器进后台停在 FoodTalks 账号，回编辑器回到 FoodTalks', () => {
    history.replaceState(null, '', '/ft/ft-default')
    openSection('admin/rules')
    expect(here()).toBe('/admin/rules?account=ft-default')
    openSection('admin/assets')
    expect(here()).toBe('/admin/assets?account=ft-default')
    openSection('editor')
    expect(here()).toBe('/ft/ft-default')
  })

  it('公众号编辑器同样带账号；分组标题不跳', () => {
    history.replaceState(null, '', '/mp/foodtalks-mp')
    openSection('admin')
    expect(here()).toBe('/mp/foodtalks-mp')
    openSection('admin/rules')
    expect(here()).toBe('/admin/rules?account=foodtalks-mp')
    openSection('editor')
    expect(here()).toBe('/mp/foodtalks-mp')
  })
})
