import { createNpmDirs } from '../api/create-npm-dirs.ts'
import { BaseCreateNpmDirsCommand } from '../def/create-npm-dirs.ts'

export class CreateNpmDirsCommand extends BaseCreateNpmDirsCommand {
  async execute() {
    await createNpmDirs(this.getOptions())
  }
}
