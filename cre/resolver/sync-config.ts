// Writes config.<target>.json for every CRE target from deployments/*.json.
//   bun run sync-config
import { TARGETS, render } from './targets'

for (const target of Object.keys(TARGETS) as (keyof typeof TARGETS)[]) {
	await Bun.write(`${import.meta.dir}/${TARGETS[target].file}`, await render(target))
	console.log(`${TARGETS[target].file} ← ${TARGETS[target].network}`)
}
