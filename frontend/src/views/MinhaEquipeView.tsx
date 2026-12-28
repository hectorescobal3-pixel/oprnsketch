import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { WorkspaceContext } from '../components/HeaderNavigation';
import { AppStorage, TeamMemberRecord, TeamSaleRecord } from '../services/app-storage';
import { fetchWithAuthRetry, getFirebaseAuthClient } from '../services/firebase-client';
import { getApiBaseUrl } from '../services/user-plan-service';
import { formatBRL } from '../utils/formatters';
import { logClientWarning } from '../utils/safe-log';

interface MinhaEquipeViewProps {
  context: WorkspaceContext;
  onNavigateModule?: (moduleId: 'configuracoes') => void;
}

type TeamPeriodFilter = 'today' | 'week' | 'month' | 'year' | 'last30' | 'custom';
type IndividualPeriodFilter = 'today' | 'week' | 'month' | 'year' | 'custom';

function isSaleInPeriod(
  soldAtIso: string,
  period: TeamPeriodFilter | IndividualPeriodFilter,
  customStart: string,
  customEnd: string
): boolean {
  const saleDate = new Date(soldAtIso);
  if (Number.isNaN(saleDate.getTime())) return false;
  const now = new Date();
  const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  if (period === 'today') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    return saleDate >= start && saleDate <= endOfToday;
  }
  if (period === 'week') {
    const day = now.getDay();
    const diffToMonday = day === 0 ? 6 : day - 1;
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - diffToMonday, 0, 0, 0, 0);
    return saleDate >= start && saleDate <= endOfToday;
  }
  if (period === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
    return saleDate >= start && saleDate <= endOfToday;
  }
  if (period === 'year') {
    const start = new Date(now.getFullYear(), 0, 1, 0, 0, 0, 0);
    return saleDate >= start && saleDate <= endOfToday;
  }
  if (period === 'last30') {
    const start = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    return saleDate >= start && saleDate <= endOfToday;
  }
  if (period === 'custom') {
    if (customStart) {
      const s = new Date(`${customStart}T00:00:00.000`);
      if (!Number.isNaN(s.getTime()) && saleDate < s) return false;
    }
    if (customEnd) {
      const e = new Date(`${customEnd}T23:59:59.999`);
      if (!Number.isNaN(e.getTime()) && saleDate > e) return false;
    }
    return true;
  }
  return true;
}

function getGoalForPeriod(member: TeamMemberRecord, period: TeamPeriodFilter | IndividualPeriodFilter): number {
  const baseMonthly = member.monthlyGoal ?? (member.goalAmount || 2000);
  if (period === 'today') return Math.max(1, Math.round(baseMonthly / 30));
  if (period === 'week') return member.weeklyGoal ?? Math.max(1, Math.round(baseMonthly / 4));
  if (period === 'year') return member.yearlyGoal ?? baseMonthly * 12;
  return baseMonthly;
}

function getGroupGoalForPeriod(baseMonthlyGroupGoal: number, period: TeamPeriodFilter): number {
  const safeBase = Math.max(0, baseMonthlyGroupGoal);
  if (period === 'today') return Math.round(safeBase / 30);
  if (period === 'week') return Math.round(safeBase / 4);
  if (period === 'year') return safeBase * 12;
  return safeBase;
}

function isConcludedSale(sale: TeamSaleRecord): boolean {
  return sale.status !== 'ESTORNADA';
}

export const MinhaEquipeView: React.FC<MinhaEquipeViewProps> = ({ context, onNavigateModule }) => {
  const [members, setMembers] = useState<TeamMemberRecord[]>(() => AppStorage.getTeamMembers());
  const [teamPeriod, setTeamPeriod] = useState<TeamPeriodFilter>('month');
  const [customStart, setCustomStart] = useState<string>('');
  const [customEnd, setCustomEnd] = useState<string>('');
  const [showArchived, setShowArchived] = useState<boolean>(true);

  // Meta do Grupo / Equipe
  const [groupGoalMonthly, setGroupGoalMonthly] = useState<number>(() => AppStorage.getTeamGroupGoal());
  const [isEditingGroupGoal, setIsEditingGroupGoal] = useState<boolean>(false);
  const [groupGoalInput, setGroupGoalInput] = useState<string>(() => String(AppStorage.getTeamGroupGoal()));

  // Sincronização remota com backend (GET /api/team/members) sem mascarar erros
  const [isSyncingTeam, setIsSyncingTeam] = useState<boolean>(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Navegação para página individual dedicada do colaborador
  const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
  const [indPeriod, setIndPeriod] = useState<IndividualPeriodFilter>('month');
  const [indCustomStart, setIndCustomStart] = useState<string>('');
  const [indCustomEnd, setIndCustomEnd] = useState<string>('');
  const [hoveredSliceIndex, setHoveredSliceIndex] = useState<number | null>(null);
  const [isEditingGoal, setIsEditingGoal] = useState(false);
  const [isEditingMember, setIsEditingMember] = useState(false);
  const [confirmingArchive, setConfirmingArchive] = useState(false);

  // Adicionar colaborador manualmente
  const [showAddForm, setShowAddForm] = useState(false);
  const [newCollabName, setNewCollabName] = useState('');
  const [newCollabHandle, setNewCollabHandle] = useState('');
  const [newCollabGoal, setNewCollabGoal] = useState('2000');
  const [newCollabComm, setNewCollabComm] = useState('20');

  // Edição dos dados do colaborador
  const [editMemberName, setEditMemberName] = useState('');
  const [editMemberHandle, setEditMemberHandle] = useState('');
  const [editMemberComm, setEditMemberComm] = useState('');

  // Edição da meta individual
  const [editGoalAmount, setEditGoalAmount] = useState('');
  const [editGoalSalesCount, setEditGoalSalesCount] = useState('');
  const [editCommPct, setEditCommPct] = useState('');

  // Registro manual de venda (100% genérico para o negócio do usuário)
  const [saleProductName, setSaleProductName] = useState('');
  const [saleAmount, setSaleAmount] = useState('');
  const [saleCommRate, setSaleCommRate] = useState('');
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const corpProfile = AppStorage.getProfile(context.type);

  const syncRemoteTeamMembers = useCallback(async () => {
    const apiBase = getApiBaseUrl();
    if (!apiBase || !getFirebaseAuthClient()?.currentUser) return;
    setIsSyncingTeam(true);
    setSyncError(null);
    try {
      const res = await fetchWithAuthRetry(`${apiBase}/api/team/members`, {
        method: 'GET',
      });
      if (!res.ok) {
        const errPayload = (await res.json().catch(() => ({}))) as { message?: string };
        setSyncError(
          errPayload.message ||
            `Não foi possível sincronizar os colaboradores vinculados no servidor (HTTP ${res.status}).`
        );
        return;
      }
      const data = (await res.json()) as {
        members?: Array<{
          memberUid: string;
          companyUsername: string;
          name: string;
          handleOrEmail: string;
          profession?: string;
          status: 'VINCULADO' | 'DESVINCULADO';
          linkedAt: string;
        }>;
      };
      if (Array.isArray(data.members)) {
        const merged = AppStorage.mergeRemoteLinkedMembers(data.members);
        setMembers(merged);
      }
    } catch (err: unknown) {
      logClientWarning('MinhaEquipeView.syncRemoteTeamMembers', err);
      setSyncError('Falha de conexão ao sincronizar colaboradores vinculados na nuvem.');
    } finally {
      setIsSyncingTeam(false);
    }
  }, []);

  useEffect(() => {
    void syncRemoteTeamMembers();
    const onCloudSynced = () => {
      setMembers(AppStorage.getTeamMembers());
      setGroupGoalMonthly(AppStorage.getTeamGroupGoal());
    };
    window.addEventListener('opensketch:cloud-synced', onCloudSynced);
    return () => window.removeEventListener('opensketch:cloud-synced', onCloudSynced);
  }, [syncRemoteTeamMembers]);

  useEffect(() => {
    if (!isEditingGroupGoal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsEditingGroupGoal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isEditingGroupGoal]);

  const showNotice = (msg: string) => {
    setFeedbackMsg(msg);
    setTimeout(() => setFeedbackMsg(null), 3500);
  };

  const memberSummaries = useMemo(() => {
    return members.map((member) => {
      const periodSales: TeamSaleRecord[] = member.sales.filter((s) =>
        isSaleInPeriod(s.soldAt, teamPeriod, customStart, customEnd)
      );
      const concludedSales = periodSales.filter(isConcludedSale);
      const totalSold = concludedSales.reduce((acc, s) => acc + s.grossAmount, 0);
      const totalCommission = concludedSales.reduce((acc, s) => acc + s.commissionAmount, 0);
      const periodGoal = getGoalForPeriod(member, teamPeriod);
      const progressPct =
        periodGoal > 0 ? Math.min(100, Math.round((totalSold / periodGoal) * 100)) : 0;
      return {
        member,
        periodSales,
        totalSold,
        totalCommission,
        periodGoal,
        salesCount: concludedSales.length,
        progressPct,
      };
    });
  }, [members, teamPeriod, customStart, customEnd]);

  // KPIs consolidados preservam vendas históricas mesmo de colaboradores arquivados/desvinculados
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

  const activeMembersCount = useMemo(
    () => members.filter((m) => m.status !== 'ARQUIVADO').length,
    [members]
  );

  const visibleMemberSummaries = useMemo(
    () => (showArchived ? memberSummaries : memberSummaries.filter((i) => i.member.status !== 'ARQUIVADO')),
    [memberSummaries, showArchived]
  );

  const groupPeriodGoal = getGroupGoalForPeriod(groupGoalMonthly, teamPeriod);
  const groupProgressPct =
    groupPeriodGoal > 0 ? Math.min(100, Math.round((teamTotals.totalSold / groupPeriodGoal) * 100)) : 0;

  const selectedMember = useMemo(
    () => members.find((m) => m.id === selectedMemberId) || null,
    [members, selectedMemberId]
  );

  const individualData = useMemo(() => {
    if (!selectedMember) return null;
    const periodSales = selectedMember.sales.filter((s) =>
      isSaleInPeriod(s.soldAt, indPeriod, indCustomStart, indCustomEnd)
    );
    const concludedSales = periodSales.filter(isConcludedSale);
    const refundedSales = periodSales.filter((s) => !isConcludedSale(s));

    const totalSold = concludedSales.reduce((acc, s) => acc + s.grossAmount, 0);
    const totalCommission = concludedSales.reduce((acc, s) => acc + s.commissionAmount, 0);
    const refundedTotal = refundedSales.reduce((acc, s) => acc + s.grossAmount, 0);
    const targetGoal = getGoalForPeriod(selectedMember, indPeriod);
    const progressPct =
      targetGoal > 0 ? Math.min(100, Math.round((totalSold / targetGoal) * 100)) : 0;

    const remainingGoal = Math.max(0, targetGoal - totalSold);
    const chartBase = Math.max(totalSold + remainingGoal, 1);

    const rawPie: Array<{ label: string; value: number; color: string }> = [];
    if (totalSold > 0) {
      rawPie.push({ label: 'Vendas Concluídas', value: totalSold, color: '#10B981' });
    }
    if (remainingGoal > 0 || rawPie.length === 0) {
      rawPie.push({ label: 'Restante da Meta', value: remainingGoal, color: '#272C34' });
    }

    const pieItems = rawPie.map((item) => ({
      ...item,
      percentage: Math.round((item.value / chartBase) * 100),
    }));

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
      periodSales,
      concludedCount: concludedSales.length,
      refundedCount: refundedSales.length,
      refundedTotal,
      totalSold,
      totalCommission,
      targetGoal,
      progressPct,
      pieItems,
      donutSlices,
    };
  }, [selectedMember, indPeriod, indCustomStart, indCustomEnd]);

  const openMemberPage = (member: TeamMemberRecord) => {
    setSelectedMemberId(member.id);
    setIndPeriod('month');
    setIsEditingGoal(false);
    setIsEditingMember(false);
    setConfirmingArchive(false);
    setHoveredSliceIndex(null);
    setEditGoalAmount(String(getGoalForPeriod(member, 'month')));
    setEditGoalSalesCount(
      typeof member.goalSalesCount === 'number' ? String(member.goalSalesCount) : ''
    );
    setEditCommPct(String(member.commissionPct));
    setEditMemberName(member.name);
    setEditMemberHandle(member.handleOrEmail);
    setEditMemberComm(String(member.commissionPct));
    setSaleCommRate(String(member.commissionPct));
    setSaleProductName('');
    setSaleAmount('');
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

  const handleSaveGroupGoal = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = Number(String(groupGoalInput).replace(',', '.')) || 0;
    const saved = AppStorage.saveTeamGroupGoal(parsed);
    setGroupGoalMonthly(saved);
    setIsEditingGroupGoal(false);
    showNotice(`✓ Meta mensal do grupo atualizada para ${formatBRL(saved)}!`);
  };

  const handleSaveMemberDetails = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember || !editMemberName.trim() || !editMemberHandle.trim()) return;
    const commVal = Math.max(0, Math.min(100, Number(editMemberComm) || 0));
    const updated = AppStorage.updateTeamMemberDetails(selectedMember.id, {
      name: editMemberName,
      handleOrEmail: editMemberHandle,
      commissionPct: commVal,
    });
    setMembers(updated);
    setSaleCommRate(String(commVal));
    setEditCommPct(String(commVal));
    setIsEditingMember(false);
    showNotice(`✓ Dados de ${editMemberName.trim()} atualizados!`);
  };

  const handleArchiveOrReactivateMember = async () => {
    if (!selectedMember) return;
    if (selectedMember.status === 'ARQUIVADO') {
      const updated = AppStorage.reactivateTeamMember(selectedMember.id);
      setMembers(updated);
      showNotice(`✓ ${selectedMember.name} reativado na equipe!`);
      return;
    }
    const updated = AppStorage.archiveTeamMember(selectedMember.id);
    setMembers(updated);
    setConfirmingArchive(false);
    if (selectedMember.linkedMemberUid) {
      try {
        const apiBase = getApiBaseUrl();
        if (apiBase && getFirebaseAuthClient()?.currentUser) {
          await fetchWithAuthRetry(
            `${apiBase}/api/team/members/${encodeURIComponent(selectedMember.linkedMemberUid)}`,
            { method: 'DELETE' }
          );
        }
      } catch (err: unknown) {
        logClientWarning('MinhaEquipeView.unlinkRemoteMember', err);
      }
    }
    showNotice(`✓ ${selectedMember.name} desvinculado/arquivado (histórico de vendas preservado).`);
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
    setEditMemberComm(editCommPct);
    setIsEditingGoal(false);
    showNotice(`✓ Meta (${periodKey === 'week' ? 'Semana' : periodKey === 'year' ? 'Ano' : 'Mês'}) de ${selectedMember.name} atualizada!`);
  };

  const handleRegisterSale = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember) return;
    const gross = Number(String(saleAmount).replace(',', '.')) || 0;
    if (gross <= 0) {
      showNotice('Informe um valor bruto maior que zero para registrar a venda.');
      return;
    }
    const rate =
      saleCommRate.trim() !== ''
        ? Math.max(0, Math.min(100, Number(String(saleCommRate).replace(',', '.')) || 0))
        : selectedMember.commissionPct;
    const resolvedProductName = saleProductName.trim() || 'Serviço / Produto';

    const updated = AppStorage.addTeamMemberSale(selectedMember.id, {
      productName: resolvedProductName,
      grossAmount: gross,
      commissionRate: rate,
    });
    setMembers(updated);
    setSaleProductName('');
    setSaleAmount('');

    AppStorage.recordProgressEvent('CORPORATE', {
      module: 'financeiro',
      actionType: 'team_sale_registered',
      contextTag: 'fechado',
      summary: `Venda de ${formatBRL(gross)} registrada na equipe (${selectedMember.name})`,
    });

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
  // PÁGINA INDIVIDUAL DEDICADA DO COLABORADOR
  // ============================================================================
  if (individualData) {
    const {
      member,
      periodSales,
      concludedCount,
      refundedCount,
      refundedTotal,
      totalSold,
      totalCommission,
      targetGoal,
      progressPct,
      pieItems,
      donutSlices,
    } = individualData;
    const periodTitle =
      indPeriod === 'today'
        ? 'Hoje'
        : indPeriod === 'week'
        ? 'Semana'
        : indPeriod === 'year'
        ? 'Ano'
        : indPeriod === 'custom'
        ? 'Período Personalizado'
        : 'Mês';
    const isArchived = member.status === 'ARQUIVADO';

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
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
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
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                <h1 style={{ margin: 0, fontSize: '24px', fontWeight: 700, color: '#F8FAFC' }}>
                  {member.name}
                </h1>
                <span
                  style={{
                    fontSize: '11px',
                    fontWeight: 700,
                    padding: '3px 9px',
                    borderRadius: '999px',
                    backgroundColor: isArchived ? 'rgba(148, 163, 184, 0.16)' : 'rgba(16, 185, 129, 0.16)',
                    border: isArchived ? '1px solid #64748B' : '1px solid #10B981',
                    color: isArchived ? '#CBD5E1' : '#A7F3D0',
                  }}
                >
                  {member.status}
                </span>
              </div>
              <div style={{ fontSize: '13px', color: '#94A3B8', marginTop: '3px', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span>{member.handleOrEmail} • Comissão padrão: {member.commissionPct}%</span>
                {member.profession && (
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 600,
                      padding: '2px 8px',
                      borderRadius: '999px',
                      backgroundColor: 'rgba(59, 130, 246, 0.14)',
                      border: '1px solid rgba(96, 165, 250, 0.35)',
                      color: '#93C5FD',
                    }}
                  >
                    💼 {member.profession}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => {
                setIsEditingMember((prev) => !prev);
                setIsEditingGoal(false);
                setEditMemberName(member.name);
                setEditMemberHandle(member.handleOrEmail);
                setEditMemberComm(String(member.commissionPct));
              }}
              style={{
                padding: '9px 14px',
                borderRadius: '9px',
                border: '1px solid #2C333D',
                backgroundColor: '#1C1E22',
                color: '#E2E8F0',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {isEditingMember ? 'Fechar Edição' : '✏️ Editar Colaborador'}
            </button>
            <button
              type="button"
              onClick={() => {
                setIsEditingGoal((prev) => !prev);
                setIsEditingMember(false);
                setEditGoalAmount(String(targetGoal));
                setEditCommPct(String(member.commissionPct));
              }}
              style={{
                padding: '9px 14px',
                borderRadius: '9px',
                border: '1px solid #4A7296',
                backgroundColor: '#2C4863',
                color: '#FFFFFF',
                fontSize: '12.5px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {isEditingGoal ? 'Fechar Meta' : `⚙️ Editar Meta (${periodTitle})`}
            </button>
            {isArchived ? (
              <button
                type="button"
                onClick={() => void handleArchiveOrReactivateMember()}
                style={{
                  padding: '9px 14px',
                  borderRadius: '9px',
                  border: '1px solid #10B981',
                  backgroundColor: 'rgba(16, 185, 129, 0.14)',
                  color: '#A7F3D0',
                  fontSize: '12.5px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Reativar Colaborador
              </button>
            ) : confirmingArchive ? (
              <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <button
                  type="button"
                  onClick={() => void handleArchiveOrReactivateMember()}
                  style={{
                    padding: '8px 12px',
                    borderRadius: '8px',
                    border: '1px solid #EF4444',
                    backgroundColor: 'rgba(239, 68, 68, 0.2)',
                    color: '#FECACA',
                    fontSize: '12px',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Confirmar Desvínculo
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingArchive(false)}
                  style={{
                    padding: '8px 10px',
                    borderRadius: '8px',
                    border: '1px solid #2C333D',
                    backgroundColor: '#121417',
                    color: '#94A3B8',
                    fontSize: '12px',
                    cursor: 'pointer',
                  }}
                >
                  Cancelar
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmingArchive(true)}
                style={{
                  padding: '9px 14px',
                  borderRadius: '9px',
                  border: '1px solid #3F272B',
                  backgroundColor: 'rgba(239, 68, 68, 0.08)',
                  color: '#FCA5A5',
                  fontSize: '12.5px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Desvincular / Arquivar
              </button>
            )}
          </div>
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

        {/* Edição de Dados do Colaborador */}
        {isEditingMember && (
          <form onSubmit={handleSaveMemberDetails} style={{ ...cardStyle, borderColor: '#3B82F6' }}>
            <h2 style={{ margin: '0 0 12px 0', fontSize: '15px', fontWeight: 700 }}>
              Editar Dados do Colaborador
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px', marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Nome
                <input type="text" required value={editMemberName} onChange={(e) => setEditMemberName(e.target.value)} style={inputStyle} />
              </label>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                @ ou E-mail
                <input type="text" required value={editMemberHandle} onChange={(e) => setEditMemberHandle(e.target.value)} style={inputStyle} />
              </label>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Comissão Padrão (%)
                <input type="number" min="0" max="100" step="0.5" value={editMemberComm} onChange={(e) => setEditMemberComm(e.target.value)} style={inputStyle} />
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
              Salvar Alterações
            </button>
          </form>
        )}

        {/* 1. Seletor de Período Individual */}
        <div style={{ ...cardStyle, padding: '14px 18px', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '10px' }}>
          <span style={{ fontSize: '12.5px', fontWeight: 700, color: '#94A3B8', marginRight: '4px' }}>
            Período Individual:
          </span>
          {(
            [
              { id: 'today', label: 'Hoje' },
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
                  border: active ? '1px solid #3B82F6' : '1px solid #2C333D',
                  backgroundColor: active ? '#1D4ED8' : '#121417',
                  color: active ? '#FFFFFF' : '#94A3B8',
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

        {/* 2. Barra de Progresso de Metas */}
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
            <div style={{ fontSize: '12px', color: '#94A3B8' }}>Vendas Concluídas ({periodTitle})</div>
            <div style={{ fontSize: '24px', fontWeight: 800, marginTop: '4px' }}>{concludedCount}</div>
            {refundedCount > 0 && (
              <div style={{ fontSize: '11.5px', color: '#F59E0B', marginTop: '4px' }}>
                Estornadas no período: {refundedCount} ({formatBRL(refundedTotal)})
              </div>
            )}
          </div>
          <div style={cardStyle}>
            <div style={{ fontSize: '12px', color: '#94A3B8' }}>Faturamento Concluído (R$)</div>
            <div style={{ fontSize: '24px', fontWeight: 800, color: '#10B981', marginTop: '4px' }}>
              {formatBRL(totalSold)}
            </div>
          </div>
          <div style={cardStyle}>
            <div style={{ fontSize: '12px', color: '#94A3B8' }}>Comissão Acumulada (R$)</div>
            <div style={{ fontSize: '24px', fontWeight: 800, color: '#93C5FD', marginTop: '4px' }}>
              {formatBRL(totalCommission)}
            </div>
          </div>
        </div>

        {/* 4. Gráfico de Pizza + Registro de Venda Genérico */}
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
              Registrar Venda do Colaborador
            </h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px', marginBottom: '12px' }}>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px', gridColumn: '1 / -1' }}>
                Produto / Serviço Vendido *
                <input
                  type="text"
                  required
                  placeholder="Ex: Consultoria, Projeto, Pacote Mensal, Serviço Avulso..."
                  value={saleProductName}
                  onChange={(e) => setSaleProductName(e.target.value)}
                  style={inputStyle}
                />
              </label>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Valor Bruto (R$) *
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  placeholder="Ex: 450.00"
                  value={saleAmount}
                  onChange={(e) => setSaleAmount(e.target.value)}
                  style={inputStyle}
                />
              </label>
              <label style={{ fontSize: '12px', color: '#94A3B8', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                Comissão (%)
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  value={saleCommRate}
                  onChange={(e) => setSaleCommRate(e.target.value)}
                  style={inputStyle}
                />
              </label>
            </div>
            <button
              type="submit"
              disabled={isArchived}
              style={{
                width: '100%',
                padding: '10px 14px',
                borderRadius: '8px',
                border: '1px solid #4A7296',
                backgroundColor: isArchived ? '#1E252F' : '#2C4863',
                color: isArchived ? '#64748B' : '#FFFFFF',
                fontSize: '13px',
                fontWeight: 700,
                cursor: isArchived ? 'not-allowed' : 'pointer',
              }}
            >
              {isArchived ? 'Colaborador arquivado (reativar para lançar vendas)' : 'Registrar Venda'}
            </button>
          </form>
        </div>

        {/* 5. Histórico Detalhado de Vendas (Preservando Estornos) */}
        <div style={cardStyle}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
            <h2 style={{ margin: 0, fontSize: '16px', fontWeight: 700 }}>
              Histórico Detalhado de Vendas ({periodSales.length})
            </h2>
            <span style={{ fontSize: '12px', color: '#64748B' }}>
              Vendas estornadas permanecem no histórico para auditoria e não somam nos KPIs.
            </span>
          </div>
          {periodSales.length === 0 ? (
            <div style={{ fontSize: '13px', color: '#94A3B8', padding: '14px', backgroundColor: '#121417', borderRadius: '8px', border: '1px solid #272C34' }}>
              Nenhuma venda registrada neste período. Use o formulário acima para lançar uma venda.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {periodSales.map((sale) => {
                const isRefunded = sale.status === 'ESTORNADA';
                return (
                  <div
                    key={sale.id}
                    style={{
                      backgroundColor: '#121417',
                      border: isRefunded ? '1px solid rgba(245, 158, 11, 0.35)' : '1px solid #272C34',
                      borderRadius: '10px',
                      padding: '12px 14px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '12px',
                      flexWrap: 'wrap',
                      opacity: isRefunded ? 0.78 : 1,
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span
                          style={{
                            fontWeight: 700,
                            fontSize: '14px',
                            color: '#F8FAFC',
                            textDecoration: isRefunded ? 'line-through' : 'none',
                          }}
                        >
                          {sale.productName}
                        </span>
                        <span
                          style={{
                            fontSize: '10.5px',
                            fontWeight: 700,
                            padding: '2px 8px',
                            borderRadius: '999px',
                            border: isRefunded ? '1px solid #F59E0B' : '1px solid #10B981',
                            color: isRefunded ? '#FDE68A' : '#A7F3D0',
                            backgroundColor: isRefunded ? 'rgba(245, 158, 11, 0.14)' : 'rgba(16, 185, 129, 0.14)',
                          }}
                        >
                          {isRefunded ? 'ESTORNADA' : 'CONCLUÍDA'}
                        </span>
                      </div>
                      <div style={{ fontSize: '12px', color: '#64748B', marginTop: '2px' }}>
                        {new Date(sale.soldAt).toLocaleString('pt-BR')}
                        {isRefunded && sale.cancelledAt
                          ? ` • Estornada em ${new Date(sale.cancelledAt).toLocaleString('pt-BR')}`
                          : ''}
                      </div>
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                      <div style={{ textAlign: 'right' }}>
                        <div
                          style={{
                            fontWeight: 800,
                            fontSize: '15px',
                            color: isRefunded ? '#94A3B8' : '#10B981',
                            textDecoration: isRefunded ? 'line-through' : 'none',
                          }}
                        >
                          {formatBRL(sale.grossAmount)}
                        </div>
                        <div style={{ fontSize: '12px', color: isRefunded ? '#64748B' : '#93C5FD' }}>
                          Comissão ({sale.commissionRate}%): {formatBRL(sale.commissionAmount)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const updated = AppStorage.toggleTeamSaleRefund(member.id, sale.id);
                          setMembers(updated);
                          showNotice(
                            isRefunded
                              ? '✓ Venda reativada como concluída.'
                              : '✓ Venda marcada como estornada (histórico preservado).'
                          );
                        }}
                        style={{
                          padding: '6px 10px',
                          borderRadius: '7px',
                          border: isRefunded ? '1px solid #10B981' : '1px solid #78350F',
                          backgroundColor: isRefunded ? 'rgba(16, 185, 129, 0.1)' : 'rgba(245, 158, 11, 0.1)',
                          color: isRefunded ? '#A7F3D0' : '#FDE68A',
                          fontSize: '11.5px',
                          fontWeight: 600,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {isRefunded ? 'Reativar' : 'Cancelar / Estornar'}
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
  // VISÃO GERAL DA EQUIPE (Meta de Grupo + Lista Clicável de Colaboradores)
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
            Clique em qualquer colaborador para abrir sua página individual ({corpProfile.username || '@empresa'}).
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          {onNavigateModule && (
            <button
              type="button"
              onClick={() => onNavigateModule('configuracoes')}
              style={{
                padding: '10px 14px',
                borderRadius: '10px',
                border: '1px solid #2C333D',
                backgroundColor: '#1C1E22',
                color: '#CBD5E1',
                fontSize: '12.5px',
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              🔑 Código de Vínculo
            </button>
          )}
            <button
              type="button"
              onClick={() => setShowAddForm((prev) => !prev)}
              style={{
                padding: '10px 16px',
                borderRadius: '10px',
                border: '1px solid #2563EB',
                backgroundColor: '#1D4ED8',
                color: '#FFFFFF',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {showAddForm ? 'Fechar Formulário' : '+ Adicionar Colaborador'}
            </button>
        </div>
      </div>

      {/* Erro explícito de sincronização (nunca mascara falha como 0 colaboradores) */}
      {syncError && (
        <div
          role="alert"
          style={{
            padding: '12px 16px',
            borderRadius: '10px',
            backgroundColor: 'rgba(239, 68, 68, 0.12)',
            border: '1px solid #EF4444',
            color: '#FECACA',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px',
          }}
        >
          <span>⚠️ {syncError}</span>
          <button
            type="button"
            disabled={isSyncingTeam}
            onClick={() => void syncRemoteTeamMembers()}
            style={{
              padding: '6px 12px',
              borderRadius: '7px',
              border: '1px solid #60A5FA',
              backgroundColor: '#2563EB',
              color: '#FFFFFF',
              fontSize: '12px',
              fontWeight: 700,
              cursor: isSyncingTeam ? 'wait' : 'pointer',
            }}
          >
            {isSyncingTeam ? 'Sincronizando...' : '🔄 Tentar novamente'}
          </button>
        </div>
      )}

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
            Novo Colaborador / Vendedor (Cadastro Manual)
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
              border: '1px solid #2563EB',
              backgroundColor: '#1D4ED8',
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

      {/* Meta do Grupo / Equipe (Compacta e Editável) */}
      <div style={{ ...cardStyle, padding: '16px 20px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '10px' }}>
          <div>
            <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#94A3B8', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              🎯 Meta do Grupo / Equipe
            </div>
            <div style={{ fontSize: '18px', fontWeight: 800, color: '#F8FAFC', marginTop: '2px' }}>
              {formatBRL(teamTotals.totalSold)} / {formatBRL(groupPeriodGoal)} —{' '}
              <span style={{ color: groupProgressPct >= 100 ? '#10B981' : '#60A5FA' }}>
                {groupProgressPct}% atingido
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              setGroupGoalInput(String(groupGoalMonthly));
              setIsEditingGroupGoal(true);
            }}
            style={{
              padding: '7px 14px',
              borderRadius: '8px',
              border: '1px solid #334155',
              backgroundColor: '#161B22',
              color: '#E2E8F0',
              fontSize: '12.5px',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            ✏️ Editar Meta do Grupo
          </button>
        </div>
        <div style={{ height: '10px', backgroundColor: '#121417', borderRadius: '999px', overflow: 'hidden', border: '1px solid #272C34' }}>
          <div
            style={{
              width: `${groupProgressPct}%`,
              height: '100%',
              background: groupProgressPct >= 100 ? '#10B981' : 'linear-gradient(90deg, #1D4ED8 0%, #3B82F6 100%)',
              transition: 'width 0.3s ease',
            }}
          />
        </div>
      </div>

      {/* Modal: Definir Meta da Equipe */}
      {isEditingGroupGoal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="group-goal-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) setIsEditingGroupGoal(false);
          }}
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.72)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            zIndex: 1000,
          }}
        >
          <form
            onSubmit={handleSaveGroupGoal}
            style={{
              width: '100%',
              maxWidth: '440px',
              backgroundColor: '#1C1E22',
              border: '1px solid #334155',
              borderRadius: '16px',
              padding: '24px',
              boxShadow: '0 20px 50px rgba(0, 0, 0, 0.65)',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
              <h2 id="group-goal-modal-title" style={{ margin: 0, fontSize: '18px', fontWeight: 700, color: '#F8FAFC' }}>
                🎯 Definir Meta da Equipe
              </h2>
              <button
                type="button"
                aria-label="Fechar modal"
                onClick={() => setIsEditingGroupGoal(false)}
                style={{
                  width: '30px',
                  height: '30px',
                  borderRadius: '8px',
                  border: '1px solid #2C333D',
                  backgroundColor: '#121417',
                  color: '#94A3B8',
                  fontSize: '14px',
                  cursor: 'pointer',
                }}
              >
                ✕
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <label
                htmlFor="team-group-goal-input"
                style={{ fontSize: '13px', fontWeight: 600, color: '#E2E8F0' }}
              >
                Valor da Meta Mensal (R$)
              </label>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  backgroundColor: '#121417',
                  border: '1px solid #334155',
                  borderRadius: '10px',
                  padding: '0 12px',
                }}
              >
                <span style={{ color: '#94A3B8', fontSize: '14px', fontWeight: 700, marginRight: '8px', userSelect: 'none' }}>
                  R$
                </span>
                <input
                  id="team-group-goal-input"
                  type="number"
                  min="0"
                  step="50"
                  autoFocus
                  required
                  value={groupGoalInput}
                  onChange={(e) => setGroupGoalInput(e.target.value)}
                  style={{
                    flex: 1,
                    padding: '11px 4px',
                    border: 'none',
                    backgroundColor: 'transparent',
                    color: '#F8FAFC',
                    fontSize: '15px',
                    fontWeight: 700,
                    outline: 'none',
                  }}
                />
              </div>
              <div style={{ fontSize: '12.5px', color: '#93C5FD', fontWeight: 600 }}>
                Valor configurado:{' '}
                {formatBRL(Math.max(0, Number(String(groupGoalInput).replace(',', '.')) || 0))}
              </div>
              <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: '#94A3B8', lineHeight: 1.5 }}>
                O valor base é mensal e é proporcionalizado automaticamente nos filtros <strong>Hoje</strong> (÷ 30),{' '}
                <strong>Esta Semana</strong> (÷ 4) e <strong>Este Ano</strong> (× 12).
              </p>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '4px' }}>
              <button
                type="button"
                onClick={() => setIsEditingGroupGoal(false)}
                style={{
                  padding: '10px 16px',
                  borderRadius: '9px',
                  border: '1px solid #334155',
                  backgroundColor: '#121417',
                  color: '#E2E8F0',
                  fontSize: '13px',
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                Cancelar
              </button>
              <button
                type="submit"
                style={{
                  padding: '10px 18px',
                  borderRadius: '9px',
                  border: '1px solid #2563EB',
                  backgroundColor: '#1D4ED8',
                  color: '#FFFFFF',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Salvar Meta
              </button>
            </div>
          </form>
        </div>
      )}

      {/* KPIs Consolidados */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '14px' }}>
        <div style={cardStyle}>
          <div style={{ fontSize: '12px', color: '#94A3B8' }}>Colaboradores Ativos</div>
          <div style={{ fontSize: '24px', fontWeight: 800, marginTop: '4px' }}>{activeMembersCount}</div>
          {members.length > activeMembersCount && (
            <div style={{ fontSize: '11px', color: '#64748B', marginTop: '3px' }}>
              +{members.length - activeMembersCount} arquivado(s)
            </div>
          )}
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

      {members.length > activeMembersCount && (
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: '#94A3B8', cursor: 'pointer' }}>
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => setShowArchived(e.target.checked)}
              style={{ accentColor: '#3B82F6' }}
            />
            Mostrar colaboradores arquivados/desvinculados
          </label>
        </div>
      )}

      {/* Cards Clicáveis de Colaboradores */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 300px), 1fr))', gap: '14px' }}>
        {visibleMemberSummaries.length === 0 ? (
          <div style={{ ...cardStyle, gridColumn: '1 / -1', textAlign: 'center', padding: '36px 24px', color: '#94A3B8' }}>
            <div style={{ fontSize: '15px', fontWeight: 700, color: '#F8FAFC', marginBottom: '8px' }}>
              Nenhum colaborador vinculado ainda
            </div>
            <p style={{ margin: '0 auto 18px auto', maxWidth: '480px', fontSize: '13px', lineHeight: 1.6 }}>
              Gere o <strong>Código de Vínculo da Equipe</strong> em <strong>Configurações</strong> e compartilhe com seus colaboradores (junto com o seu <code>@</code>), ou clique em <strong>"+ Adicionar Colaborador"</strong> acima.
            </p>
            {onNavigateModule && (
              <button
                type="button"
                onClick={() => onNavigateModule('configuracoes')}
                style={{
                  padding: '10px 18px',
                  borderRadius: '9px',
                  border: '1px solid #4A7296',
                  backgroundColor: '#2C4863',
                  color: '#FFFFFF',
                  fontSize: '13px',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                ⚙️ Ir para Configurações (Gerar Código de Vínculo)
              </button>
            )}
          </div>
        ) : (
          visibleMemberSummaries.map((item) => {
            const isArchived = item.member.status === 'ARQUIVADO';
            return (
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
                  opacity: isArchived ? 0.72 : 1,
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
                    {item.member.profession && (
                      <div style={{ marginTop: '5px' }}>
                        <span
                          style={{
                            fontSize: '10.5px',
                            fontWeight: 600,
                            padding: '2px 8px',
                            borderRadius: '999px',
                            backgroundColor: 'rgba(59, 130, 246, 0.14)',
                            border: '1px solid rgba(96, 165, 250, 0.35)',
                            color: '#93C5FD',
                          }}
                        >
                          💼 {item.member.profession}
                        </span>
                      </div>
                    )}
                  </div>
                  <span
                    style={{
                      fontSize: '11px',
                      fontWeight: 700,
                      padding: '3px 8px',
                      borderRadius: '999px',
                      backgroundColor: isArchived ? 'rgba(148, 163, 184, 0.16)' : 'rgba(16, 185, 129, 0.16)',
                      border: isArchived ? '1px solid #64748B' : '1px solid #10B981',
                      color: isArchived ? '#CBD5E1' : '#A7F3D0',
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
            );
          })
        )}
      </div>
    </div>
  );
};
