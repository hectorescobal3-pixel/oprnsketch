/**
 * Formata valores numéricos em Real Brasileiro (R$ 1.234,56).
 */
export function formatBRL(value: number): string {
  const safe = Number.isFinite(value) ? value : 0;
  return safe.toLocaleString('pt-BR', {
    style: 'currency',
    currency: 'BRL',
  });
}
