import type Household from '#models/household'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class HouseholdTransformer extends BaseTransformer<Household> {
  toObject() {
    return this.pick(this.resource, ['id', 'name'])
  }
}
