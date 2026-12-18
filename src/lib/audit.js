// Registro das ações do administrador. Nunca guardar senhas, tokens ou links completos aqui.

export function auditStmt(env, actor, action, detail) {
  return env.DB.prepare('INSERT INTO audit_log (actor, action, detail) VALUES (?, ?, ?)')
    .bind(actor || null, action, detail == null ? null : String(detail).slice(0, 500));
}

export async function audit(env, actor, action, detail) {
  await auditStmt(env, actor, action, detail).run();
}
