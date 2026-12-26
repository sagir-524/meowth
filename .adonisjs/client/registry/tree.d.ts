/* eslint-disable prettier/prettier */
import type { routes } from './index.ts'

export interface ApiDefinition {
  home: typeof routes['home']
  session: {
    create: typeof routes['session.create']
    store: typeof routes['session.store']
    destroy: typeof routes['session.destroy']
  }
  dashboard: typeof routes['dashboard']
  accounts: {
    index: typeof routes['accounts.index']
    store: typeof routes['accounts.store']
    update: typeof routes['accounts.update']
    destroy: typeof routes['accounts.destroy']
    archive: typeof routes['accounts.archive']
    restore: typeof routes['accounts.restore']
    count: typeof routes['accounts.count']
  }
  categories: {
    index: typeof routes['categories.index']
    store: typeof routes['categories.store']
    starter: typeof routes['categories.starter']
    update: typeof routes['categories.update']
    destroy: typeof routes['categories.destroy']
    archive: typeof routes['categories.archive']
    restore: typeof routes['categories.restore']
  }
}
