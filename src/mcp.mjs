// What Orca starts for every agent, through ~/.monorepofy/mcp.mjs. The folder is where the agent works.
import { serve } from './server.mjs'

serve({ input: process.stdin, output: process.stdout, folder: process.cwd() })
