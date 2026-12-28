import { prePublish } from '../api/pre-publish.ts'
import { BasePrePublishCommand } from '../def/pre-publish.ts'

export class PrePublishCommand extends BasePrePublishCommand {
  async execute() {
    // @ts-expect-error const 'npm' | 'lerna' to string
    await prePublish(this.getOptions())
  }
}
