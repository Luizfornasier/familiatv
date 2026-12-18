// Importação dos guias XMLTV (implementada na tarefa do guia).
export async function epgStep(env, job, { failJob }) {
  await failJob(env, job, 'Importação de guia ainda não disponível.');
  return { did: 'failed', jobId: job.id };
}
