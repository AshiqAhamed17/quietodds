// CRE targets → the workflow config each one runs with. The addresses come from
// deployments/*.json (the same files the app, relayer and forge scripts use), so
// a redeploy or a new chain is `bun run sync-config`, not hand-edited JSON.
// A new chain: its deployments files, a target here, and the same target in
// workflow.yaml and ../project.yaml (with an RPC for its chain).
const DEPLOYMENTS = `${import.meta.dir}/../../deployments`

export const TARGETS = {
	'staging-settings': { network: 'sepolia', file: 'config.staging.json', readAt: 'latest' },
	'production-settings': { network: 'sepolia', file: 'config.production.json', readAt: 'finalized' },
} as const

const read = (name: string) => Bun.file(`${DEPLOYMENTS}/${name}`).json()

/** The workflow config for one target, as the file should read. */
export async function configFor(target: keyof typeof TARGETS) {
	const { network, readAt } = TARGETS[target]
	const external = await read(`${network}.json`)
	const core = await read(`quietodds-${network}.json`)
	return {
		schedule: '0 */10 * * * *',
		chainSelectorName: external.cre.chainSelectorName as string,
		markets: core.Markets as string,
		receiver: core.ResolverReceiver as string,
		readAt,
		maxMarketsPerRun: 4,
		gasLimit: '5000000',
		batches: core.BatchSwapper as string,
	}
}

export const render = async (target: keyof typeof TARGETS) => JSON.stringify(await configFor(target), null, 2) + '\n'
