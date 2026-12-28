#!/usr/bin/env node
import { cli } from './index.ts'

cli.runExit(process.argv.slice(2))
