import { universalizeBinaries } from '../api/universalize.ts'
import { BaseUniversalizeCommand } from '../def/universalize.ts'

export class UniversalizeCommand extends BaseUniversalizeCommand {
  async execute() {
    await universalizeBinaries(this.getOptions())
  }
}
