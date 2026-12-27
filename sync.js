// Sincroniza o progresso (variável st do index.html) com o Supabase.
// 1) Preencha com os dados do seu projeto. Use SOMENTE a chave publicável (nunca a secret/service_role).
const SUPABASE_URL = 'https://carybxwvndrjntscyzes.supabase.co';
const SUPABASE_CHAVE = 'sb_publishable_ysLAHvexmqj2EdJQTJDgxg_GR7QK8RI';

// ---------- junção das mudanças ----------
const ehObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
// compara ignorando a ordem das chaves (o banco pode reordenar) e tratando lista vazia como ausente
const assinatura = v => Array.isArray(v) ? (v.length ? '[' + v.map(assinatura) + ']' : undefined)
  : ehObj(v) ? '{' + Object.keys(v).sort().filter(k => assinatura(v[k]) !== undefined).map(k => JSON.stringify(k) + ':' + assinatura(v[k])) + '}'
  : JSON.stringify(v);

// base = último estado sincronizado. O que mudou neste aparelho vence; o resto vem da nuvem.
function juntar(base, local, nuvem) {
  if (ehObj(local) && ehObj(nuvem)) {
    const r = {};
    for (const k of new Set([...Object.keys(local), ...Object.keys(nuvem)])) {
      const v = juntar(base?.[k], local[k], nuvem[k]);
      if (v !== undefined) r[k] = v;
    }
    return r;
  }
  if (assinatura(local) !== assinatura(base)) return local;
  // uma lista vazia continua existindo, pois a página espera encontrá-la
  return nuvem === undefined && Array.isArray(local) && !local.length ? local : nuvem;
}

(function () {
  const db = window.supabase?.createClient(SUPABASE_URL, SUPABASE_CHAVE);

  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  status.style.cssText = 'margin:0;font-size:.85rem';
  const sair = document.createElement('button');
  sair.textContent = 'Sair';
  sair.hidden = true;
  sair.style.cssText = 'background:transparent;color:#fff';
  document.getElementById('lado').append(status, sair);

  if (!db) { status.textContent = 'Sem conexão: salvando só neste aparelho.'; return; }

  const tela = document.createElement('div');
  tela.style.cssText = 'position:fixed;inset:0;z-index:10;background:var(--bg);display:none;place-items:center;padding:16px';
  tela.innerHTML = `<section class="bl" style="width:min(100%,360px)"><h2>Entrar</h2>
    <form class="form">
      <label>E-mail<input type="email" autocomplete="username" required></label>
      <label>Senha<input type="password" autocomplete="current-password" required></label>
      <button type="submit">Entrar</button><p role="alert"></p>
    </form></section>`;
  document.body.append(tela);
  const form = tela.querySelector('form'), [email, senha] = form.querySelectorAll('input'), erro = form.querySelector('p');
  form.onsubmit = async e => {
    e.preventDefault();
    erro.textContent = 'Entrando...';
    const { error } = await db.auth.signInWithPassword({ email: email.value, password: senha.value });
    erro.textContent = error ? 'Não deu para entrar. Confira o e-mail, a senha e a internet.' : '';
    if (!error) sincronizar();
  };
  // apaga o que ficou neste navegador, para não passar de uma conta para outra
  function limparAparelho() {
    for (const k of ['cronograma-v1', 'cronograma-base-v1', 'cronograma-log-v1', 'cronograma-dono']) localStorage.removeItem(k);
  }
  sair.onclick = async () => {
    if (!await sincronizar()) { status.textContent = 'Não consegui salvar. Confira a internet e toque em Sair de novo.'; return; }
    await db.auth.signOut({ scope: 'local' });
    limparAparelho();
    location.reload();
  };
  function mostrarLogin(sim) { tela.style.display = sim ? 'grid' : 'none'; sair.hidden = sim; }

  const lerBase = id => { try { const b = JSON.parse(localStorage.getItem('cronograma-base-v1')); return b?.id === id ? b.dados : {}; } catch (e) { return {}; } };
  const digitando = () => document.activeElement?.matches('input:not([type=checkbox]), textarea');

  let ocupado = false, espera;
  const lerFila = () => { try { return JSON.parse(localStorage.getItem('cronograma-log-v1')) || []; } catch (e) { return []; } };
  async function enviarLog(id) {
    const fila = lerFila();
    if (!fila.length) return;
    // o id vem do aparelho: se o envio for repetido, o registro não é duplicado
    const { error } = await db.from('log_tarefas')
      .upsert(fila.map(e => ({ ...e, user_id: id })), { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw error;
    const enviados = new Set(fila.map(e => e.id));
    localStorage.setItem('cronograma-log-v1', JSON.stringify(lerFila().filter(e => !enviados.has(e.id))));
  }
  async function sincronizar() {
    if (ocupado) return agendar();
    ocupado = true;
    try {
      const { data: { session } } = await db.auth.getSession();
      if (!session) { mostrarLogin(true); return; }
      mostrarLogin(false);
      const id = session.user.id;
      const dono = localStorage.getItem('cronograma-dono');
      if (dono && dono !== id) { limparAparelho(); localStorage.setItem('cronograma-dono', id); location.reload(); return; }
      localStorage.setItem('cronograma-dono', id);
      await enviarLog(id);
      const { data, error } = await db.from('progresso').select('dados, atualizado_em').eq('user_id', id).maybeSingle();
      if (error) throw error;

      // não redesenha a tela no meio de uma digitação
      const nuvem = data?.dados ?? {};
      const junto = juntar(lerBase(id), st, nuvem);
      const mudouAqui = assinatura(junto) !== assinatura(st);
      if (mudouAqui && digitando()) return agendar();
      if (mudouAqui) {
        for (const k of Object.keys(st)) if (!(k in junto)) delete st[k];
        Object.assign(st, junto);
        try { localStorage.setItem('cronograma-v1', JSON.stringify(st)); } catch (e) {}
        render(); progresso();
      }
      const enviado = JSON.parse(JSON.stringify(st));
      if (assinatura(enviado) !== assinatura(nuvem)) {
        const linha = { user_id: id, dados: enviado, atualizado_em: new Date().toISOString() };
        // só grava se ninguém gravou depois da leitura; senão, lê de novo e junta outra vez
        const r = data
          ? await db.from('progresso').update(linha).eq('user_id', id).eq('atualizado_em', data.atualizado_em).select('user_id')
          : await db.from('progresso').insert(linha).select('user_id');
        if (r.error) throw r.error;
        if (!r.data.length) return agendar();
      }
      try { localStorage.setItem('cronograma-base-v1', JSON.stringify({ id, dados: enviado })); } catch (e) {}
      status.textContent = 'Salvo na nuvem.';
      return true;
    } catch (e) {
      console.error(e);
      status.textContent = 'Ainda não salvo na nuvem. Guardado neste aparelho.';
    } finally { ocupado = false; }
  }
  function agendar() { clearTimeout(espera); espera = setTimeout(sincronizar, 1500); }

  addEventListener('salvou', agendar);
  addEventListener('online', sincronizar);
  document.addEventListener('visibilitychange', sincronizar);
  setInterval(sincronizar, 30000);
  sincronizar();
})();
