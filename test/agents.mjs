// The agents' server, for the tests.
import { PassThrough } from 'node:stream'
import { talkTo } from '../demo/agent.mjs'
import { serve } from '../src/server.mjs'
import { gitHub, orcaProjects } from './helpers.mjs'

/** A server in this process, where GitHub has these pull requests. */
export function startServer(folder, pulls = {}, { visibility, projects = async () => orcaProjects, patienceMs } = {}) {
  const [input, output] = [new PassThrough(), new PassThrough()]
  serve({ input, output, folder, patienceMs, others: { ask: gitHub(pulls, { visibility }), projects, runs: async () => [] } })
  return { ...talkTo(input, output), input }
}
