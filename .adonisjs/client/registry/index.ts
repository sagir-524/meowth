/* eslint-disable prettier/prettier */
import type { AdonisEndpoint } from '@tuyau/core/types'
import type { Registry } from './schema.d.ts'
import type { ApiDefinition } from './tree.d.ts'

export type { Route, Path } from './schema.d.ts'

const placeholder: any = {}

const routes = {
  'home': {
    methods: ["GET","HEAD"],
    pattern: '/',
    tokens: [[0,"/"]],
    types: placeholder as Registry['home']['types'],
  },
  'session.create': {
    methods: ["GET","HEAD"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['session.create']['types'],
  },
  'session.store': {
    methods: ["POST"],
    pattern: '/login',
    tokens: [[0,"login"]],
    types: placeholder as Registry['session.store']['types'],
  },
  'dashboard': {
    methods: ["GET","HEAD"],
    pattern: '/dashboard',
    tokens: [[0,"dashboard"]],
    types: placeholder as Registry['dashboard']['types'],
  },
  'session.destroy': {
    methods: ["POST"],
    pattern: '/logout',
    tokens: [[0,"logout"]],
    types: placeholder as Registry['session.destroy']['types'],
  },
  'accounts.index': {
    methods: ["GET","HEAD"],
    pattern: '/accounts',
    tokens: [[0,"accounts"]],
    types: placeholder as Registry['accounts.index']['types'],
  },
  'accounts.store': {
    methods: ["POST"],
    pattern: '/accounts',
    tokens: [[0,"accounts"]],
    types: placeholder as Registry['accounts.store']['types'],
  },
  'accounts.update': {
    methods: ["PUT"],
    pattern: '/accounts/:id',
    tokens: [[0,"accounts"],[1,"id"]],
    types: placeholder as Registry['accounts.update']['types'],
  },
  'accounts.destroy': {
    methods: ["DELETE"],
    pattern: '/accounts/:id',
    tokens: [[0,"accounts"],[1,"id"]],
    types: placeholder as Registry['accounts.destroy']['types'],
  },
  'accounts.archive': {
    methods: ["POST"],
    pattern: '/accounts/:id/archive',
    tokens: [[0,"accounts"],[1,"id"],[0,"archive"]],
    types: placeholder as Registry['accounts.archive']['types'],
  },
  'accounts.restore': {
    methods: ["POST"],
    pattern: '/accounts/:id/restore',
    tokens: [[0,"accounts"],[1,"id"],[0,"restore"]],
    types: placeholder as Registry['accounts.restore']['types'],
  },
  'accounts.count': {
    methods: ["POST"],
    pattern: '/accounts/:id/count',
    tokens: [[0,"accounts"],[1,"id"],[0,"count"]],
    types: placeholder as Registry['accounts.count']['types'],
  },
} as const satisfies Record<string, AdonisEndpoint>

export { routes }

export const registry = {
  routes,
  $tree: {} as ApiDefinition,
}

declare module '@tuyau/core/types' {
  export interface UserRegistry {
    routes: typeof routes
    $tree: ApiDefinition
  }
}
