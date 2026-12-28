import { describe, expect, it } from 'vitest';
import { resolveProfessionConfig } from '../frontend/src/config/professionsConfig';

describe('Adaptação de Ficha de Clientes (Grátis e Pago + Profissão/Subnicho "Outros")', () => {
  it('1. Profissão fixa formal (ex: Direito & Jurídico / Contabilidade) ativa Ficha Completa (full) sem depender de plano', () => {
    const juridico = resolveProfessionConfig('Direito & Jurídico', 'Advocacia Cível & Família');
    const contabilidade = resolveProfessionConfig('Contabilidade & Finanças', 'Escritório Contábil');
    expect(juridico.clientRegistrationMode).toBe('full');
    expect(contabilidade.clientRegistrationMode).toBe('full');
  });

  it('2. Profissão "Outros" com texto formal manual (ex: Locação de equipamentos) ativa Ficha Completa (full)', () => {
    const locacao = resolveProfessionConfig('Outros', 'Locação de equipamentos');
    const locacaoDireta = resolveProfessionConfig('Locação de equipamentos', '');
    expect(locacao.clientRegistrationMode).toBe('full');
    expect(locacaoDireta.clientRegistrationMode).toBe('full');
  });

  it('3. Profissão "Outros" com texto simples manual (ex: Barbearia domiciliar) ativa Cadastro Rápido (rapid)', () => {
    const barbearia = resolveProfessionConfig('Outros', 'Barbearia domiciliar');
    const manicure = resolveProfessionConfig('Manicure e Pedicure', '');
    expect(barbearia.clientRegistrationMode).toBe('rapid');
    expect(manicure.clientRegistrationMode).toBe('rapid');
  });

  it('4. Texto manual ambíguo usa fallback seguro (rapid) e subnicho formal em profissão rapid promove para full', () => {
    const ambiguo = resolveProfessionConfig('Outros', 'Atendimento criativo sob demanda');
    expect(ambiguo.clientRegistrationMode).toBe('rapid');

    const rapidComSubnichoFormal = resolveProfessionConfig('Serviços Gerais', 'Aluguel de tendas e contratos');
    expect(rapidComSubnichoFormal.clientRegistrationMode).toBe('full');
  });
});
