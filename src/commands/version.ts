import { version } from '../api/version.ts'
import { BaseVersionCommand } from '../def/version.ts'

export class VersionCommand extends BaseVersionCommand {
  async execute() {
    await version(this.getOptions())
  }
}
