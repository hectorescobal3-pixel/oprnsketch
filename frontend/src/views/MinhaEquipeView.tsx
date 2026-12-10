import React, { useEffect, useMemo, useState } from 'react';
import { WorkspaceContext } from '../components/HeaderNavigation';
import { AppStorage, TeamMemberRecord, TeamSaleRecord } from '../services/app-storage';
import { formatBRL } from '../utils/formatters';

interface MinhaEquipeViewProps {
  context: WorkspaceContext;
}

type TeamPeriodFilter = 'today' | 'week' | 'month' | 'year' | 'last30' | 'custom';
type IndividualPeriodFilter = 'week' | 'month' | 'year' | 'custom';

function isSaleInPeriod(
  soldAtIso: string,
  period: TeamPeriodFilter | IndividualPeriodFilter,
  customStart: string,
  customEnd: string
): boolean {
  const saleDate = new Date(soldAtIso);
  if (Number.isNaN(saleDate.getTime())) return false;
  const now = new Date();

  if (period === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    return saleDate >= start && saleDate <= now;
  }
  if (period === 'week') {
    const day = now.getDay();
    const diffToMonday = day === 0 ? 6 : day - 1;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMonday, 0, 0, 0, 0);
    return saleDate >= start && saleDate <= now;
  }
  if (period === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    return saleDate >= start && saleDate <= now;
  }
  if (period === 'year') {
    const start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
    return saleDate >= start && saleDate <= now;
  }
  if (period === 'last30') {
    const start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    return saleDate >= start && saleDate <= now;
  }
  if (period === 'custom') {
    if (customStart) {
      const s = new Date(`${customStart}T00:00:00`);
      if (!Number.isNaN(s.getTime()) && saleDate < s) return false;
    }
    if (customEnd) {
      const e = new Date(`${customEnd}T23:59:59`);
      if (!Number.isNaN(e.getTime()) && saleDate > e) return false;
    }
    return true;
  }
  return true;
}

function getGoalForPeriod(member: TeamMemberRecord, period: TeamPeriodFilter | IndividualPeriodFilter): number {
  if (period === 'week') return member.weeklyGoal ?? Math.round((member.goalAmount || 2000) / 4);
  if (period === 'year') return member.yearlyGoal ?? (member.goalAmount || 2000) * 12;
  return member.monthlyGoal ?? (member.goalAmount || 2000);
}

export const MinhaEquipeView: React.FC<MinhaEquipeViewProps> = ({ context }) => {
  const [members, setMembers] = useState<TeamMemberRecord[]>(() => AppStorage.getTeamMembers());
  const [teamPeriod, setTeamPeriod] = useState<TeamPeriodFilter>('month');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');

  // Navegação para página individual dedicada do colaborador
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [indPeriod, setIndPeriod] = useState<IndividualPeriodFilter>('month');
  const [indCustomStart, setIndCustomStart] = useState<string>('');
  const [indCustomEnd, setIndCustomEnd] = useState<string>('');
  const [hoveredSliceIndex, setHoveredSliceIndex] = useState<number | null>(null);
  const [isEditingGoal, setIsEditingGoal] = useState(false);
  const [showBothPlans, setShowBothPlans] = useState<boolean>(true);
  const [singlePlanFilter, setSinglePlanFilter] = useState<'mensal' | 'vitalicio'>('mensal');
  const [confirmingClearSales, setConfirmingClearSales] = useState<boolean>(false);

  // Adicionar colaborador manualmente
  const [showAddForm, setShowAddForm] = useState(false);
  const [newCollabName, setNewCollabName] = useState('');
  const [newCollabHandle, setNewCollabHandle] = useState('');
  const [newCollabGoal, setNewCollabGoal] = useState('2000');
  const [newCollabComm, setNewCollabComm] = useState('20');

  // Edição da meta individual
  const [editGoalAmount, setEditGoalAmount] = useState('');
  const [editGoalSalesCount, setEditGoalSalesCount] = useState('');
  const [editCommPct, setEditCommPct] = useState('');

  // Registro manual de venda
  const [saleProduct, setSaleProduct] = useState<'Plano Mensal' | 'Plano Vitalício' | 'Ambos (Mensal + Vitalício)' | 'Outro / Personalizado'>('Plano Vitalício');
  const [customSaleProductName, setCustomSaleProductName] = useState('');
  const [launchBothPlans, setLaunchBothPlans] = useState<boolean>(false);
  const [saleAmount, setSaleAmount] = useState('119.99');
  const [saleCommRate, setSaleCommRate] = useState('');
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const corpProfile = AppStorage.getProfile(context.type);

  useEffect(() => {
    const onCloudSynced = () => setMembers(AppStorage.getTeamMembers());
    window.addEventListener('opensketch:cloud-synced', onCloudSynced);
    return () => window.removeEventListener('opensketch:cloud-synced', onCloudSynced);
  }, []);

  const showNotice = (msg: string) => {
    setFeedbackMsg(msg);
    setTimeout(() => setFeedbackMsg(null), 3200);
  };

  const memberSummaries = useMemo(() => {
    return members.map((member) => {
      const periodSales: TeamSaleRecord[] = member.sales.filter((s) =>
        isSaleInPeriod(s.soldAt, teamPeriod, customStart, customEnd)
      );
      const totalSold = periodSales.reduce((acc, s) => acc + s.grossAmount, 0);
      const totalCommission = periodSales.reduce((acc, s) => acc + s.commissionAmount, 0);
      const periodGoal = getGoalForPeriod(member, teamPeriod);
      const progressPct =
        periodGoal > 0 ? Math.min(100, Math.round((totalSold / periodGoal) * 100)) : 0;
      return {
        member,
        periodSales,
        totalSold,
        totalCommission,
        periodGoal,
        salesCount: periodSales.length,
        progressPct,
      };
    });
  }, [members, teamPeriod, customStart, customEnd]);

  const teamTotals = useMemo(() => {
    return memberSummaries.reduce(
      (acc, item) => ({
        totalSold: acc.totalSold + item.totalSold,
        totalCommission: acc.totalCommission + item.totalCommission,
        salesCount: acc.salesCount + item.salesCount,
      }),
      { totalSold: 0, totalCommission: 0, salesCount: 0 }
    );
  }, [memberSummaries]);

  const selectedMember = useMemo(
    () => members.find((m) => m.id === selectedMemberId) || null,
    [members, selectedMemberId]
  );

  const classifySalePlan = (productName: string): 'mensal' | 'vitalicio' | 'outro' => {
    const lower = (productName || '').toLowerCase();
    if (lower.includes('mensal')) return 'mensal';
    if (lower.includes('vital')) return 'vitalicio';
    return 'outro';
  };

  const individualData = useMemo(() => {
    if (!selectedMember) return null;
    const periodSales = selectedMember.sales.filter((s) =>
      isSaleInPeriod(s.soldAt, indPeriod, indCustomStart, indCustomEnd)
    );

    const mensalSales = periodSales.filter((s) => classifySalePlan(s.productName) === 'mensal');
    const vitalicioSales = periodSales.filter((s) => classifySalePlan(s.productName) === 'vitalicio');
    const outroSales = periodSales.filter((s) => classifySalePlan(s.productName) === 'outro');

    const mensalTotal = mensalSales.reduce((acc, s) => acc + s.grossAmount, 0);
    const vitalicioTotal = vitalicioSales.reduce((acc, s) => acc + s.grossAmount, 0);
    const outroTotal = outroSales.reduce((acc, s) => acc + s.grossAmount, 0);

    const filteredSales = showBothPlans
      ? periodSales
      : singlePlanFilter === 'mensal'
      ? mensalSales
      : vitalicioSales;

    const totalSold = filteredSales.reduce((acc, s) => acc + s.grossAmount, 0);
    const totalCommission = filteredSales.reduce((acc, s) => acc + s.commissionAmount, 0);
    const targetGoal = getGoalForPeriod(selectedMember, indPeriod);
    const progressPct =
      targetGoal > 0 ? Math.min(100, Math.round((totalSold / targetGoal) * 100)) : 0;

    // Distribuição para o gráfico de pizza (Mensal + Vitalício + Restante da Meta)
    const remainingGoal = Math.max(0, targetGoal - totalSold);
    const chartBase = Math.max(totalSold + remainingGoal, 1);

    const rawPie: Array<{ label: string; value: number; color: string }> = [];
    if (showBothPlans) {
      if (mensalTotal > 0) rawPie.push({ label: 'Plano Mensal', value: mensalTotal, color: '#3B82F6' });
      if (vitalicioTotal > 0) rawPie.push({ label: 'Plano Vitalício', value: vitalicioTotal, color: '#10B981' });
      if (outroTotal > 0) rawPie.push({ label: 'Outros / Avulsos', value: outroTotal, color: '#F59E0B' });
      if (remainingGoal > 0 || rawPie.length === 0) {
        rawPie.push({ label: 'Restante da Meta', value: remainingGoal, color: '#272C34' });
      }
    } else {
      const planLabel = singlePlanFilter === 'mensal' ? 'Plano Mensal' : 'Plano Vitalício';
      const planColor = singlePlanFilter === 'mensal' ? '#3B82F6' : '#10B981';
      if (totalSold > 0) rawPie.push({ label: planLabel, value: totalSold, color: planColor });
      if (remainingGoal > 0 || rawPie.length === 0) {
        rawPie.push({ label: 'Restante da Meta', value: remainingGoal, color: '#272C34' });
      }
    }

    const pieItems = rawPie.map((item) => ({
      ...item,
      percentage: Math.round((item.value / chartBase) * 100),
    }));

    // Construção das fatias SVG no mesmo padrão do módulo Metas e Objetivos
    let accumulatedAngle = 0;
    const radius = 70;
    const center = 100;
    const donutSlices = pieItems
      .filter((i) => i.percentage > 0)
      .map((item, idx, arr) => {
        const pct = arr.length === 1 ? 99.99 : item.percentage;
        const angle = (pct / 100) * 360;
        const startAngle = accumulatedAngle;
        const endAngle = accumulatedAngle + angle;
        accumulatedAngle += angle;
        const startRad = ((startAngle - 90) * Math.PI) / 180;
        const endRad = ((endAngle - 90) * Math.PI) / 180;
        const x1 = center + radius * Math.cos(startRad);
        const y1 = center + radius * Math.sin(startRad);
        const x2 = center + radius * Math.cos(endRad);
        const y2 = center + radius * Math.sin(endRad);
        const largeArc = angle > 180 ? 1 : 0;
        const pathData = `M ${center} ${center} L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`;
        return { ...item, pathData, index: idx };
      });

    return {
      member: selectedMember,
      filteredSales,
      totalSold,
      totalCommission,
      mensalTotal,
      vitalicioTotal,
      mensalCount: mensalSales.length,
      vitalicioCount: vitalicioSales.length,
      salesCount: filteredSales.length,
      targetGoal,
      progressPct,
      pieItems,
      donutSlices,
    };
  }, [selectedMember, indPeriod, indCustomStart, indCustomEnd, showBothPlans, singlePlanFilter]);

  const openMemberPage = (member: TeamMemberRecord) => {
    setSelectedMemberId(member.id);
    setIndPeriod('month');
    setIsEditingGoal(false);
    setHoveredSliceIndex(null);
    setEditGoalAmount(String(getGoalForPeriod(member, 'month')));
    setEditGoalSalesCount(
      typeof member.goalSalesCount === 'number' ? String(member.goalSalesCount) : ''
    );
    setEditCommPct(String(member.commissionPct));
    setSaleCommRate(String(member.commissionPct));
  };

  const handleChangeIndividualPeriod = (nextPeriod: IndividualPeriodFilter) => {
    setIndPeriod(nextPeriod);
    if (selectedMember) {
      setEditGoalAmount(String(getGoalForPeriod(selectedMember, nextPeriod)));
    }
  };

  const handleAddCollaborator = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCollabName.trim() || !newCollabHandle.trim()) return;
    const updated = AppStorage.addTeamMember({
      name: newCollabName,
      handleOrEmail: newCollabHandle,
      goalAmount: Number(newCollabGoal) || 2000,
      commissionPct: Number(newCollabComm) || 20,
    });
    setMembers(updated);
    setNewCollabName('');
    setNewCollabHandle('');
    setShowAddForm(false);
    showNotice('✓ Colaborador adicionado à equipe!');
  };

  const handleSaveMemberGoal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember) return;
    const periodKey =
      indPeriod === 'week' || indPeriod === 'month' || indPeriod === 'year' ? indPeriod : 'month';
    const updated = AppStorage.updateTeamMemberGoal(
      selectedMember.id,
      Number(editGoalAmount) || 0,
      Number(editCommPct) || 0,
      editGoalSalesCount.trim() !== '' ? Number(editGoalSalesCount) || 0 : undefined,
      periodKey
    );
    setMembers(updated);
    setSaleCommRate(editCommPct);
    setIsEditingGoal(false);
    showNotice(`✓ Meta (${periodKey === 'week' ? 'Semana' : periodKey === 'year' ? 'Ano' : 'Mês'}) de ${selectedMember.name} atualizada!`);
  };

  const handleRegisterSale = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember) return;
    const rate =
      saleCommRate.trim() !== '' ? Number(saleCommRate) || 0 : selectedMember.commissionPct;

    if (launchBothPlans || saleProduct === 'Ambos (Mensal + Vitalício)') {
      AppStorage.addTeamMemberSale(selectedMember.id, {
        productName: 'Plano Mensal',
        grossAmount: 39.99,
        commissionRate: rate,
      });
      const updated = AppStorage.addTeamMemberSale(selectedMember.id, {
        productName: 'Plano Vitalício',
        grossAmount: 119.99,
        commissionRate: rate,
      });
      setMembers(updated);
      showNotice(`✓ Vendas de Plano Mensal (R$ 39,99) + Plano Vitalício (R$ 119,99) registradas para ${selectedMember.name}!`);
      return;
    }

    const gross = Number(saleAmount) || 0;
    if (gross <= 0) return;
    const resolvedProductName =
      saleProduct === 'Outro / Personalizado'
        ? customSaleProductName.trim() || 'Serviço / Produto Avulso'
        : saleProduct;
    const updated = AppStorage.addTeamMemberSale(selectedMember.id, {
      productName: resolvedProductName,
      grossAmount: gross,
      commissionRate: rate,
    });
    setMembers(updated);
    showNotice(`✓ Venda de ${formatBRL(gross)} registrada para ${selectedMember.name}!`);
  };

  const cardStyle: React.CSSProperties = {
    backgroundColor: '#1C1E22',
    border: '1px solid #272C34',
    borderRadius: '14px',
    padding: '20px',
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '10px 12px',
    borderRadius: '8px',
    border: '1px solid #2C333D',
    backgroundColor: '#121417',
    color: '#F8FAFC',
    fontSize: '13.5px',
    boxSizing: 'border-box',
    outline: 'none',
  };

  // ============================================================================
  // PÁGINA INDIVIDUAL DEDICADA DO COLABORADOR (Espelhando Metas e Objetivos)
  // ============================================================================
  if (individualData) {
    const {
      member,
      filteredSales,
      totalSold,
      totalCommission,
      mensalTotal,
      vitalicioTotal,
      mensalCount,
      vitalicioCount,
      salesCount,
      targetGoal,
      progressPct,
      pieItems,
      donutSlices,
    } = individualData;
    const periodTitle =
      indPeriod === 'week'
        ? 'Semana'
        : indPeriod === 'year'
        ? 'Ano'
        : indPeriod === 'custom'
        ? 'Período Personalizado'
        : 'Mês';

    return (
      <div
        className="responsive-view-container"
        style={{
          flex: 1,
          padding: '24px',
          overflowY: 'auto',
          backgroundColor: '#121417',
          color: '#F8FAFC',
          display: 'flex',
          flexDirection: 'column',
          gap: '20px',
        }}
      >
        {/* Botão Voltar + Cabeçalho do Colaborador */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <button
              type="button"
              onClick={() => setSelectedMemberId(null)}
              style={{
                width: 'fit-content',
                padding: '7px 14px',
                borderRadius: '8px',
                border: '1px solid #2C333D',
                backgroundColor: '#1C1E22',
                color: '#CBD5E1',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              ← Voltar para Minha Equipe
            </button>
            <div>
              <h1 style={{ margin: 0, fontSize: '24px', fontWeight: 700, color: '#F8FAFC' }}>
                {member.name}
              </h1>
              <div style={{ fontSize: '13px', color: '#94A3B8', marginTop: '3px' }}>
                {member.handleOrEmail} • Comissão padrão: {member.commissionPct}% • Status: {member.status}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setIsEditingGoal((prev) => !prev);
              setEditGoalAmount(String(targetGoal));
              setEditCommPct(String(member.commissionPct));
            }}
            style={{
              padding: '10px 16px',
              borderRadius: '10px',
              border: '1px solid #4A7296',
              backgroundColor: '#2C4863',
              color: '#FFFFFF',
              fontSize: '13px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            {isEditingGoal ? 'Fechar Edição de Meta' : `⚙️ Editar Meta (${periodTitle})`}
          </button>
        </div>

        {feedbackMsg && (
          <div
            style={{
              padding: '10px 14px',
              borderRadius: '10px',
              backgroundColor: 'rgba(16, 185, 129, 0.14)',
              border: '1px solid #10B981',
              color: '#A7F3D0',
              fontSize: '13px',
              fontWeight: 600,
            }}
          >
            {feedbackMsg}
          </div>
        )}

        {/* 1. Seletor de Período Individual (Semana / Mês / Ano / Personalizado) */}
        <div style={{ ...cardStyle, padding: '14px 18px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#94A3B8', marginRight: '4px' }}>
            Período Individual:
          </span>
          {(
            [
              { id: 'week', label: 'Semana' },
              { id: 'month', label: 'Mês' },
              { id: 'year', label: 'Ano' },
              { id: 'custom', label: 'Personalizado' },
            ] as Array<{ id: IndividualPeriodFilter; label: string }>
          ).map((opt) => {
            const active = indPeriod === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleChangeIndividualPeriod(opt.id)}
                style={{
                  padding: '7px 14px',
                  borderRadius: '8px',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: active ? '1px solid #60A5FA' : '1px solid #2C333D',
                  backgroundColor: active ? 'rgba(59, 130, 246, 0.22)' : '#121417',
                  color: active ? '#F8FAFC' : '#94A3B8',
                }}
              >
                {opt.label}
              </button>
            );
          })}

          {indPeriod === 'custom' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <input
                type="date"
                value={indCustomStart}
                onChange={(e) => setIndCustomStart(e.target.value)}
                style={{ ...inputStyle, width: 'auto', padding: '6px 10px' }}
              />
              <span style={{ color: '#64748B', fontSize: '12px' }}>até</span>
              <input
                type="date"
                value={indCustomEnd}
                onChange={(e) => setIndCustomEnd(e.target.value)}
                style={{ ...inputStyle, width: 'auto', padding: '6px 10px' }}
              />
            </div>
          )}

          {/* Checkbox Ver Ambos (Mensal + Vitalício) */}
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                cursor: 'pointer',
                fontSize: '12.5px',
                fontWeight: 600,
                color: '#E2E8F0',
                padding: '6px 10px',
                borderRadius: '8px',
                backgroundColor: '#121417',
                border: '1px solid #2C333D',
              }}
            >
              <input
                type="checkbox"
                checked={showBothPlans}
                onChange={(e) => setShowBothPlans(e.target.checked)}
                style={{ accentColor: '#3B82F6', width: '15px', height: '15px', cursor: 'pointer' }}
              />
              <span>Ver Ambos (Mensal + Vitalício)</span>
            </label>

            {!showBothPlans && (
              <div style={{ display: 'inline-flex', gap: '6px' }}>
                <button
                  type="button"
                  onClick={() => setSinglePlanFilter('mensal')}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '7px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: singlePlanFilter === 'mensal' ? '1px solid #3B82F6' : '1px solid #2C333D',
                    backgroundColor: singlePlanFilter === 'mensal' ? 'rgba(59, 130, 246, 0.22)' : '#121417',
                    color: singlePlanFilter === 'mensal' ? '#F8FAFC' : '#94A3B8',
                  }}
                >
                  Plano Mensal
                </button>
                <button
                  type="button"
                  onClick={() => setSinglePlanFilter('vitalicio')}
                  style={{
                    padding: '6px 10px',
                    borderRadius: '7px',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                    border: singlePlanFilter === 'vitalicio' ? '1px solid #10B981' : '1px solid #2C333D',
                    backgroundColor: singlePlanFilter === 'vitalicio' ? 'rgba(16, 185, 129, 0.22)' : '#121417',
                    color: singlePlanFilter === 'vitalicio' ? '#F8FAFC' : '#94A3B8',
                  }}
                >
                  Plano Vitalício
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Edição da Meta Individual */}
        {isEditingGoal && (
          <form onSubmit={handleSaveMemberGoal} style={{ ...cardStyle, borderColor: '#4A7296' }}>
            <h2 style={{ margin: '0 0 12px 0', fontSize: '15px', fontWeight: 700 }}>
              Definir Meta de {member.name} ({periodTitle})
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px', marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Meta de Faturamento (R$)
                <input type="number" min="0" step="10" value={editGoalAmount} onChange={(e) => setEditGoalAmount(e.target.value)} style={inputStyle} />
              </label>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Meta de Vendas (Qtd.)
                <input type="number" min="0" step="1" placeholder="Opcional" value={editGoalSalesCount} onChange={(e) => setEditGoalSalesCount(e.target.value)} style={inputStyle} />
              </label>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Comissão (%)
                <input type="number" min="0" max="100" step="0.5" value={editCommPct} onChange={(e) => setEditCommPct(e.target.value)} style={inputStyle} />
              </label>
            </div>
            <button
              type="submit"
              style={{
                padding: '9px 18px',
                borderRadius: '8px',
                border: 'none',
                backgroundColor: '#2563EB',
                color: '#FFFFFF',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Salvar Meta ({periodTitle})
            </button>
          </form>
        )}

        {/* 2. Barra de Progresso de Metas (Estilo Metas e Objetivos) */}
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
            <div>
              <div style={{ fontSize: '12px', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase' }}>
                Progresso da Meta ({periodTitle})
              </div>
              <div style={{ fontSize: '20px', fontWeight: 800, color: '#F8FAFC', marginTop: '4px' }}>
                {formatBRL(totalSold)} / {formatBRL(targetGoal)} —{' '}
                <span style={{ color: progressPct >= 100 ? '#10B981' : '#60A5FA' }}>
                  {progressPct}% concluído
                </span>
              </div>
            </div>
            <span style={{ fontSize: '13px', color: '#94A3B8' }}>
              Falta: <strong style={{ color: '#F8FAFC' }}>{formatBRL(Math.max(0, targetGoal - totalSold))}</strong>
            </span>
          </div>
          <div style={{ height: '16px', backgroundColor: '#121417', borderRadius: '999px', overflow: 'hidden', border: '1px solid #272C34' }}>
            <div
              style={{
                width: `${progressPct}%`,
                height: '100%',
                background: progressPct >= 100 ? '#10B981' : 'linear-gradient(90deg, #2563EB 0%, #60A5FA 100%)',
                transition: 'width 0.3s ease',
              }}
            />
          </div>
        </div>

        {/* 3. Resumo de Vendas (3 KPIs) */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px' }}>
          <div style={cardStyle}>
            <div style={{ fontSize: '12px', color: '#94A3B8' }}>Total de Vendas ({periodTitle})</div>
            <div style={{ fontSize: '24px', fontWeight: 800, marginTop: '4px' }}>{salesCount}</div>
            {showBothPlans && (
              <div style={{ fontSize: '11.5px', color: '#64748B', marginTop: '4px' }}>
                Mensal: {mensalCount} | Vitalício: {vitalicioCount}
              </div>
            )}
          </div>
          <div style={cardStyle}>
            <div style={{ fontSize: '12px', color: '#94A3B8' }}>Faturamento Gerado (R$)</div>
            <div style={{ fontSize: '24px', fontWeight: 800, color: '#10B981', marginTop: '4px' }}>
              {formatBRL(totalSold)}
            </div>
            {showBothPlans && (
              <div style={{ fontSize: '11.5px', color: '#64748B', marginTop: '4px' }}>
                Mensal: {formatBRL(mensalTotal)} | Vitalício: {formatBRL(vitalicioTotal)}
              </div>
            )}
          </div>
          <div style={cardStyle}>
            <div style={{ fontSize: '12px', color: '#94A3B8' }}>Comissão Acumulada (R$)</div>
            <div style={{ fontSize: '24px', fontWeight: 800, color: '#93C5FD', marginTop: '4px' }}>
              {formatBRL(totalCommission)}
            </div>
            <div style={{ fontSize: '11.5px', color: '#64748B', marginTop: '4px' }}>
              {showBothPlans ? 'Mensal + Vitalício' : singlePlanFilter === 'mensal' ? 'Somente Plano Mensal' : 'Somente Plano Vitalício'}
            </div>
          </div>
        </div>

        {/* 4. Gráfico de Pizza (SVG Donut) + Registro Manual */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '18px' }}>
          <div style={cardStyle}>
            <h2 style={{ margin: '0 0 14px 0', fontSize: '16px', fontWeight: 700 }}>
              Distribuição de Desempenho ({periodTitle})
            </h2>
            <div style={{ display: 'flex', alignItems: 'center', gap: '20px', flexWrap: 'wrap' }}>
              <div style={{ width: '160px', height: '160px', flexShrink: 0 }}>
                <svg viewBox="0 0 200 200" width="100%" height="100%">
                  {donutSlices.map((slice) => (
                    <path
                      key={slice.index}
                      d={slice.pathData}
                      fill={slice.color}
                      opacity={hoveredSliceIndex === null || hoveredSliceIndex === slice.index ? 1 : 0.45}
                      style={{ cursor: 'pointer', transition: 'opacity 0.15s ease' }}
                      onMouseEnter={() => setHoveredSliceIndex(slice.index)}
                      onMouseLeave={() => setHoveredSliceIndex(null)}
                    />
                  ))}
                  <circle cx="100" cy="100" r="48" fill="#1C1E22" />
                  <text x="100" y="96" textAnchor="middle" fill="#F8FAFC" fontSize="16" fontWeight="800">
                    {progressPct}%
                  </text>
                  <text x="100" y="114" textAnchor="middle" fill="#94A3B8" fontSize="10">
                    da meta
                  </text>
                </svg>
              </div>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '8px', minWidth: '150px' }}>
                {pieItems.map((item, idx) => (
                  <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12.5px', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ width: '10px', height: '10px', borderRadius: '50%', backgroundColor: item.color, display: 'inline-block' }} />
                      <span style={{ color: '#CBD5E1' }}>{item.label}</span>
                    </div>
                    <strong style={{ color: '#F8FAFC' }}>
                      {formatBRL(item.value)} ({item.percentage}%)
                    </strong>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <form onSubmit={handleRegisterSale} style={cardStyle}>
            <h2 style={{ margin: '0 0 12px 0', fontSize: '16px', fontWeight: 700 }}>
              Registrar Venda Manual / Teste
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '10px', marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Produto / Plano
                <select
                  value={launchBothPlans ? 'Ambos (Mensal + Vitalício)' : saleProduct}
                  onChange={(e) => {
                    const selected = e.target.value as 'Plano Mensal' | 'Plano Vitalício' | 'Ambos (Mensal + Vitalício)' | 'Outro / Personalizado';
                    setSaleProduct(selected);
                    if (selected === 'Ambos (Mensal + Vitalício)') {
                      setLaunchBothPlans(true);
                      setSaleAmount('159.98');
                    } else {
                      setLaunchBothPlans(false);
                      if (selected === 'Plano Mensal') setSaleAmount('39.99');
                      else if (selected === 'Plano Vitalício') setSaleAmount('119.99');
                    }
                  }}
                  style={{ ...inputStyle, cursor: 'pointer' }}
                >
                  <option value="Plano Mensal">Plano Mensal</option>
                  <option value="Plano Vitalício">Plano Vitalício</option>
                  <option value="Ambos (Mensal + Vitalício)">Ambos (Mensal + Vitalício)</option>
                  <option value="Outro / Personalizado">Outro / Personalizado</option>
                </select>
              </label>
              {!launchBothPlans && saleProduct === 'Outro / Personalizado' && (
                <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  Nome do Serviço / Produto
                  <input
                    type="text"
                    placeholder="Ex: Consultoria Avulsa"
                    value={customSaleProductName}
                    onChange={(e) => setCustomSaleProductName(e.target.value)}
                    style={inputStyle}
                  />
                </label>
              )}
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Valor Bruto (R$)
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  disabled={launchBothPlans}
                  value={launchBothPlans ? '159.98' : saleAmount}
                  onChange={(e) => setSaleAmount(e.target.value)}
                  style={{ ...inputStyle, opacity: launchBothPlans ? 0.72 : 1 }}
                />
              </label>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Comissão (%)
                <input type="number" min="0" max="100" step="0.5" value={saleCommRate} onChange={(e) => setSaleCommRate(e.target.value)} style={inputStyle} />
              </label>
            </div>
            <label
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                cursor: 'pointer',
                fontSize: '12.5px',
                color: '#CBD5E1',
                marginBottom: '12px',
              }}
            >
              <input
                type="checkbox"
                checked={launchBothPlans}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setLaunchBothPlans(checked);
                  if (checked) {
                    setSaleProduct('Ambos (Mensal + Vitalício)');
                    setSaleAmount('159.98');
                  } else {
                    setSaleProduct('Plano Vitalício');
                    setSaleAmount('119.99');
                  }
                }}
                style={{ accentColor: '#3B82F6', width: '15px', height: '15px', cursor: 'pointer' }}
              />
              <span>Lançar ambos (Mensal + Vitalício) de uma só vez</span>
            </label>
            <button
              type="submit"
              style={{
                width: '100%',
                padding: '10px 14px',
                borderRadius: '8px',
                border: '1px solid #4A7296',
                backgroundColor: '#2C4863',
                color: '#FFFFFF',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Registrar Venda
            </button>
          </form>
        </div>

        {/* 5. Histórico Detalhado de Vendas */}
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
            <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 700 }}>
              Histórico Detalhado de Vendas ({filteredSales.length})
            </h2>
            {filteredSales.length > 0 && (
              confirmingClearSales ? (
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                  <span style={{ fontSize: '12px', color: '#FCA5A5' }}>Apagar {filteredSales.length} registro(s)?</span>
                  <button
                    type="button"
                    onClick={() => {
                      const ids = filteredSales.map((s) => s.id);
                      const updated = AppStorage.clearTeamMemberSales(member.id, ids);
                      setMembers(updated);
                      setConfirmingClearSales(false);
                      showNotice(`✓ Registros do período limpos para ${member.name}.`);
                    }}
                    style={{
                      padding: '5px 10px',
                      borderRadius: '7px',
                      border: '1px solid #EF4444',
                      backgroundColor: 'rgba(239, 68, 68, 0.2)',
                      color: '#FECACA',
                      fontSize: '12px',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Sim, limpar
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingClearSales(false)}
                    style={{
                      padding: '5px 10px',
                      borderRadius: '7px',
                      border: '1px solid #2C333D',
                      backgroundColor: '#121417',
                      color: '#94A3B8',
                      fontSize: '12px',
                      fontWeight: 600,
                      cursor: 'pointer',
                    }}
                  >
                    Cancelar
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingClearSales(true)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '8px',
                    border: '1px solid #3F272B',
                    backgroundColor: 'rgba(239, 68, 68, 0.08)',
                    color: '#FCA5A5',
                    fontSize: '12px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  Limpar Registros
                </button>
              )
            )}
          </div>
          {filteredSales.length === 0 ? (
            <div style={{ fontSize: '13px', color: '#94A3B8', padding: '14px', backgroundColor: '#121417', borderRadius: '8px', border: '1px solid #272C34' }}>
              Nenhuma venda registrada neste período. Use o formulário acima para lançar uma venda.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {filteredSales.map((sale) => {
                const planType = classifySalePlan(sale.productName);
                const badgeLabel =
                  planType === 'mensal' ? 'Mensal' : planType === 'vitalicio' ? 'Vitalício' : 'Avulso';
                const badgeColor =
                  planType === 'mensal' ? '#3B82F6' : planType === 'vitalicio' ? '#10B981' : '#F59E0B';
                return (
                  <div
                    key={sale.id}
                    style={{
                      backgroundColor: '#121417',
                      border: '1px solid #272C34',
                      borderRadius: '10px',
                      padding: '12px 14px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '12px',
                      flexWrap: 'wrap',
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontWeight: 700, fontSize: '14px', color: '#F8FAFC' }}>{sale.productName}</span>
                        <span
                          style={{
                            fontSize: '10.5px',
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: '999px',
                            border: `1px solid ${badgeColor}`,
                            color: badgeColor,
                            backgroundColor: 'rgba(15, 23, 42, 0.6)',
                          }}
                        >
                          {badgeLabel}
                        </span>
                      </div>
                      <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                        {new Date(sale.soldAt).toLocaleString('pt-BR')}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                      <div style={{ textAlign: 'right' }}>
                        <div style={{ fontWeight: 800, fontSize: '15px', color: '#10B981' }}>{formatBRL(sale.grossAmount)}</div>
                        <div style={{ fontSize: '12px', color: '#93C5FD' }}>
                          Comissão ({sale.commissionRate}%): {formatBRL(sale.commissionAmount)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const updated = AppStorage.removeTeamMemberSale(member.id, sale.id);
                          setMembers(updated);
                          showNotice('✓ Venda removida do histórico.');
                        }}
                        title="Excluir esta venda"
                        style={{
                          padding: '6px 10px',
                          borderRadius: '7px',
                          border: '1px solid #3F272B',
                          backgroundColor: 'rgba(239, 68, 68, 0.08)',
                          color: '#FCA5A5',
                          fontSize: '11.5px',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Excluir
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ============================================================================
  // VISÃO GERAL DA EQUIPE (Lista Clicável de Colaboradores)
  // ============================================================================
  const teamPeriodOptions: Array<{ id: TeamPeriodFilter; label: string }> = [
    { id: 'today', label: 'Hoje' },
    { id: 'week', label: 'Esta Semana' },
    { id: 'month', label: 'Este Mês' },
    { id: 'year', label: 'Este Ano' },
    { id: 'last30', label: 'Últimos 30 dias' },
    { id: 'custom', label: 'Personalizado' },
  ];

  return (
    <div
      className="responsive-view-container"
      style={{
        flex: 1,
        padding: '24px',
        overflowY: 'auto',
        backgroundColor: '#121417',
        color: '#F8FAFC',
        display: 'flex',
        flexDirection: 'column',
        gap: '20px',
      }}
    >
      {/* Cabeçalho */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h1 style={{ margin: '0 0 6px 0', fontSize: '24px', fontWeight: 700, color: '#F8FAFC' }}>
            👥 Minha Equipe
          </h1>
          <p style={{ margin: 0, fontSize: '13.5px', color: '#94A3B8' }}>
            Clique em qualquer colaborador para abrir sua página individual ({corpProfile.username || '@empresa'}
            {corpProfile.teamLinkCode ? ` • Código: ${corpProfile.teamLinkCode}` : ''}).
          </p>
        </div>

        <button
          type="button"
          onClick={() => setShowAddForm((prev) => !prev)}
          style={{
            padding: '10px 16px',
            borderRadius: '10px',
            border: '1px solid #4A7296',
            backgroundColor: '#2C4863',
            color: '#FFFFFF',
            fontSize: '13px',
            fontWeight: 700,
            cursor: 'pointer',
          }}
        >
          {showAddForm ? 'Fechar Formulário' : '+ Adicionar Colaborador'}
        </button>
      </div>

      {feedbackMsg && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: '10px',
            backgroundColor: 'rgba(16, 185, 129, 0.14)',
            border: '1px solid #10B981',
            color: '#A7F3D0',
            fontSize: '13px',
            fontWeight: 600,
          }}
        >
          {feedbackMsg}
        </div>
      )}

      {showAddForm && (
        <form onSubmit={handleAddCollaborator} style={cardStyle}>
          <h2 style={{ margin: '0 0 14px 0', fontSize: '16px', fontWeight: 700 }}>
            Novo Colaborador / Vendedor
          </h2>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '14px' }}>
            <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
              Nome do Colaborador
              <input type="text" required placeholder="Ex: Maria Souza" value={newCollabName} onChange={(e) => setNewCollabName(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
              @ ou E-mail
              <input type="text" required placeholder="Ex: @mariasouza" value={newCollabHandle} onChange={(e) => setNewCollabHandle(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
              Meta Mensal (R$)
              <input type="number" min="0" step="10" value={newCollabGoal} onChange={(e) => setNewCollabGoal(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '5px' }}>
              Comissão Padrão (%)
              <input type="number" min="0" max="100" step="0.5" value={newCollabComm} onChange={(e) => setNewCollabComm(e.target.value)} style={inputStyle} />
            </label>
          </div>
          <button
            type="submit"
            style={{
              padding: '10px 18px',
              borderRadius: '8px',
              border: 'none',
              backgroundColor: '#2563EB',
              color: '#FFFFFF',
              fontSize: '13px',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            Salvar Colaborador
          </button>
        </form>
      )}

      {/* Seletor de Período da Equipe */}
      <div style={{ ...cardStyle, padding: '14px 18px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
        <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#94A3B8', marginRight: '4px' }}>
          Período:
        </span>
        {teamPeriodOptions.map((opt) => {
          const active = teamPeriod === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => setTeamPeriod(opt.id)}
              style={{
                padding: '7px 13px',
                borderRadius: '8px',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer',
                border: active ? '1px solid #60A5FA' : '1px solid #2C333D',
                backgroundColor: active ? 'rgba(59, 130, 246, 0.22)' : '#121417',
                color: active ? '#F8FAFC' : '#94A3B8',
              }}
            >
              {opt.label}
            </button>
          );
        })}

        {teamPeriod === 'custom' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginLeft: 'auto', flexWrap: 'wrap' }}>
            <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)} style={{ ...inputStyle, width: 'auto', padding: '6px 10px' }} />
            <span style={{ color: '#64748B', fontSize: '12px' }}>até</span>
            <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)} style={{ ...inputStyle, width: 'auto', padding: '6px 10px' }} />
          </div>
        )}
      </div>

      {/* KPIs Consolidados */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '14px' }}>
        <div style={cardStyle}>
          <div style={{ fontSize: '12px', color: '#94A3B8' }}>Colaboradores</div>
          <div style={{ fontSize: '24px', fontWeight: 800, marginTop: '4px' }}>{members.length}</div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: '12px', color: '#94A3B8' }}>Total Vendido no Período</div>
          <div style={{ fontSize: '24px', fontWeight: 800, color: '#10B981', marginTop: '4px' }}>
            {formatBRL(teamTotals.totalSold)}
          </div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: '12px', color: '#94A3B8' }}>Vendas Concluídas</div>
          <div style={{ fontSize: '24px', fontWeight: 800, marginTop: '4px' }}>{teamTotals.salesCount}</div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: '12px', color: '#94A3B8' }}>Comissões Geradas</div>
          <div style={{ fontSize: '24px', fontWeight: 800, color: '#93C5FD', marginTop: '4px' }}>
            {formatBRL(teamTotals.totalCommission)}
          </div>
        </div>
      </div>

      {/* Cards Clicáveis de Colaboradores */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '14px' }}>
        {memberSummaries.length === 0 ? (
          <div style={{ ...cardStyle, gridColumn: '1 / -1', textAlign: 'center', padding: '36px 24px', color: '#94A3B8' }}>
            <div style={{ fontSize: '15px', fontWeight: 700, color: '#F8FAFC', marginBottom: '8px' }}>
              Nenhum colaborador vinculado ainda
            </div>
            <p style={{ margin: '0 auto', maxWidth: '480px', fontSize: '13px', lineHeight: 1.6 }}>
              Gere o <strong>Código de Vínculo da Equipe</strong> em <strong>Configurações</strong> e compartilhe com seus colaboradores (junto com o seu <code>@</code>), ou clique em <strong>"+ Adicionar Colaborador"</strong> acima.
            </p>
          </div>
        ) : (
          memberSummaries.map((item) => (
            <div
              key={item.member.id}
              role="button"
              tabIndex={0}
              onClick={() => openMemberPage(item.member)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openMemberPage(item.member);
                }
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.borderColor = '#60A5FA';
                e.currentTarget.style.transform = 'translateY(-2px)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.borderColor = '#272C34';
                e.currentTarget.style.transform = 'translateY(0)';
              }}
              style={{
                ...cardStyle,
                cursor: 'pointer',
                transition: 'border-color 0.15s ease, transform 0.15s ease',
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px' }}>
                <div>
                  <strong style={{ fontSize: '16px', color: '#F8FAFC' }}>{item.member.name}</strong>
                  <div style={{ fontSize: '12.5px', color: '#94A3B8', marginTop: '2px' }}>
                    {item.member.handleOrEmail}
                  </div>
                </div>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '3px 8px',
                    borderRadius: '999px',
                    backgroundColor: 'rgba(16, 185, 129, 0.16)',
                    border: '1px solid #10B981',
                    color: '#A7F3D0',
                  }}
                >
                  {item.member.status}
                </span>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px', color: '#CBD5E1', marginBottom: '6px' }}>
                  <span>
                    Meta: <strong>{formatBRL(item.totalSold)}</strong> / {formatBRL(item.periodGoal)}
                  </span>
                  <strong style={{ color: item.progressPct >= 100 ? '#10B981' : '#93C5FD' }}>
                    {item.progressPct}%
                  </strong>
                </div>
                <div style={{ height: '8px', backgroundColor: '#121417', borderRadius: '999px', overflow: 'hidden', border: '1px solid #272C34' }}>
                  <div
                    style={{
                      width: `${item.progressPct}%`,
                      height: '100%',
                      backgroundColor: item.progressPct >= 100 ? '#10B981' : '#3B82F6',
                    }}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12.5px', color: '#94A3B8' }}>
                <span>
                  Vendas: <strong style={{ color: '#F8FAFC' }}>{item.salesCount}</strong>
                </span>
                <span style={{ color: '#93C5FD', fontWeight: 700 }}>Abrir painel individual →</span>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
