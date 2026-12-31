/* eslint-disable no-useless-return */
/* eslint-disable no-unused-vars */
import React, { useContext, useEffect, useState, useCallback, useRef } from 'react';
import { DragDropContext, DropResult } from 'react-beautiful-dnd';
import { useParams, useSearchParams } from 'react-router-dom';
import styles from './RetroPage.module.scss';
import { ProjectDetailsContext } from '../../../context/ProjectDetailsProvider';
import { IMinEvent, IRetroItem, ISprint } from '../../../types';
import ProjectHOC from '../../../components/HOC/ProjectHOC';
import DroppableColumn from '../BoardPage/components/DroppableColumn/DroppableColumn';
import {
  createRetroItem,
  deleteRetroItem,
  getRetroBoards,
  getSprintRetroItems,
  updateRetroItem,
  updateRetroStatus
} from '../../../api/retro/retro';
import CreateRetroItem from './components/CreateRetroItem/CreateRetroItem';
import DraggableRetroItem from './components/DraggableRetroItem/DraggableRetroItem';
import {
  onRetroRoomJoin,
  onRetroRoomLeave,
  onRetroItemChange,
  onRetroItemChangeCleanup,
  onRetroItemBroadcast
} from '../../../utils/socket';
import Dropdown from '../../../lib/FormV3/Dropdown/Dropdown';
import BoardColumnsPlaceholder from '../../../components/Loading/BoardColumnsPlaceholder';
import ShowCompletedCheckbox from '../../../components/Board/BoardSearch/components/ShowCompletedCheckbox/ShowCompletedCheckbox';

export default function RetroPage() {
  const [retroItems, setRetroItems] = useState<IRetroItem[]>([]);
  const [isRetroLoading, setIsRetroLoading] = useState(true);
  const [retroItemsUpdated, setRetroItemsUpdated] = useState<boolean>(false);
  const [boardDetails, setBoardDetails] = useState<any>();
  const [selectedSprintId, setSelectedSprintId] = useState<string>('');
  const [selectedBoard, setSelectedBoard] = useState<any>();
  const [currentEditId, setCurrentEditId] = useState<string | null>(null);
  const [showAllRetros, setShowAllRetros] = useState<boolean>(false);
  // The sprint whose retro is being loaded: a response for any other sprint arrived too late
  const loadingSprintIdRef = useRef<string>('');
  const projectDetails = useContext(ProjectDetailsContext);
  const [searchParams] = useSearchParams();
  const { projectId = '' } = useParams();

  const fetchRetroItems = useCallback(async (sprintId: string) => {
    if (!sprintId) return;

    const res = await getSprintRetroItems(sprintId);
    setRetroItems(res.data);
  }, []);

  useEffect(() => {
    if (!selectedSprintId) return;

    onRetroRoomJoin(selectedSprintId);

    // eslint-disable-next-line consistent-return
    return () => {
      onRetroRoomLeave();
    };
  }, [selectedSprintId]);

  useEffect(() => {
    onRetroItemChange(fetchRetroItems);

    return () => {
      onRetroItemChangeCleanup();
    };
  }, [fetchRetroItems]);

  useEffect(() => {
    if (retroItemsUpdated) {
      onRetroItemBroadcast(selectedSprintId);
      setRetroItemsUpdated(false);
    }
  }, [retroItemsUpdated]);

  const clearRetro = () => {
    setBoardDetails(undefined);
    setSelectedBoard(undefined);
    setRetroItems([]);
  };

  useEffect(() => {
    if (projectDetails.isLoadingDetails) {
      return;
    }
    const sprintId = searchParams.get('sprintId');
    const result = sprintId
      ? projectDetails.sprints.find((item) => item.id === sprintId)
      : projectDetails.sprints.find((item) => item.status === 'active');
    if (!result) {
      setIsRetroLoading(false);
      return;
    }
    if (result.status === 'completed') {
      // A completed sprint is only listed in the dropdown when all retros are shown
      setShowAllRetros(true);
    }
    setSelectedSprintId(result.id);
  }, [projectDetails.isLoadingDetails, searchParams]);

  useEffect(() => {
    loadingSprintIdRef.current = selectedSprintId;
    if (projectDetails.isLoadingDetails) {
      return;
    }
    if (!selectedSprintId) {
      return;
    }
    const sprint = projectDetails.sprints.find((item) => item.id === selectedSprintId);
    if (!sprint) {
      setIsRetroLoading(false);
      return;
    }

    setIsRetroLoading(true);
    clearRetro();

    Promise.all([getRetroBoards(sprint.id), getSprintRetroItems(sprint.id)])
      .then(([boardsRes, itemsRes]) => {
        if (loadingSprintIdRef.current !== sprint.id) return;
        setBoardDetails(boardsRes.data);
        // Use the sprint's own retro board, falling back to the first one
        setSelectedBoard(
          boardsRes.data.find((board) => board.id === sprint.retroBoard) ?? boardsRes.data[0]
        );
        setRetroItems(itemsRes.data);
      })
      .catch(() => {})
      .finally(() => {
        if (loadingSprintIdRef.current === sprint.id) setIsRetroLoading(false);
      });
  }, [selectedSprintId, projectDetails.isLoadingDetails]);

  if (projectDetails.isLoadingDetails) {
    return (
      <ProjectHOC title="Board">
        <div className={styles.boardMainContainer}>
          <BoardColumnsPlaceholder
            columns={3}
            dropdowns={2}
            cardHeight={55}
            dataTestId="retro-loading"
          />
        </div>
      </ProjectHOC>
    );
  }
  const hasRetro = Boolean(selectedSprintId && boardDetails && selectedBoard);

  const onRetroItemCreate = async (data: IRetroItem, columnId: string) => {
    if (data.content === '') {
      return;
    }
    const item = await createRetroItem(selectedSprintId, {
      content: data.content,
      status: columnId
    });
    setRetroItems((prev) => [...prev, item.data]);
    setRetroItemsUpdated(true);
  };

  const onRemoveItem = async (id: string) => {
    await deleteRetroItem(id);
    setRetroItems((prev) => prev.filter((item) => item.id !== id));
    setRetroItemsUpdated(true);
  };

  const onUpdateItem = async (id: string, data: IRetroItem) => {
    if (data.content === '') {
      return;
    }
    await updateRetroItem(id, data);
    setRetroItems((prev) =>
      prev.map((item: IRetroItem) => (item.id === id ? { ...item, content: data.content } : item))
    );
    setRetroItemsUpdated(true);
  };

  const dragEventHandler = async (result: DropResult) => {
    const toId = result.destination?.droppableId;
    const retroId = result.draggableId;
    if (!toId) {
      return;
    }

    const retroItem = retroItems.find((item) => item.id === retroId);
    if (!retroItem) {
      return;
    }
    const updateItem = { ...retroItem, ...{ status: toId } };
    setRetroItems((prev) => prev.map((item) => (item.id === retroId ? updateItem : item)));
    await updateRetroStatus(retroId, toId);
    setRetroItemsUpdated(true);
  };

  const onSprintChange = (e: IMinEvent) => {
    setSelectedSprintId(e.target.value as string);
  };

  const onBoardChange = (e: IMinEvent) => {
    setSelectedBoard(boardDetails?.find((board) => board.id === e.target.value));
  };

  const onShowAllRetrosChange = (checked: boolean) => {
    setShowAllRetros(checked);
    if (checked) {
      return;
    }
    // A completed sprint is no longer listed: go back to the active sprint, if there is one
    const selectedSprint = projectDetails.sprints.find((item) => item.id === selectedSprintId);
    if (selectedSprint?.status !== 'completed') {
      return;
    }
    const activeSprint = projectDetails.sprints.find((item) => item.status === 'active');
    if (activeSprint) {
      setSelectedSprintId(activeSprint.id);
    } else {
      setSelectedSprintId('');
      clearRetro();
    }
  };

  const ticketByStatus = retroItems?.groupBy('status') ?? [];

  // Active sprints first, then (when all retros are shown) completed sprints, newest first
  const startTime = (sprint: ISprint) =>
    sprint.startDate ? new Date(sprint.startDate).getTime() : 0;
  const activeSprints = projectDetails.sprints.filter((item) => item.status === 'active');
  const completedSprints = showAllRetros
    ? projectDetails.sprints
        .filter((item) => item.status === 'completed')
        .sort((a, b) => startTime(b) - startTime(a))
    : [];
  const sprintsOptions = [
    ...activeSprints.map((item) => ({ label: item.name, value: item.id })),
    ...completedSprints.map((item) => ({ label: `${item.name} (completed)`, value: item.id }))
  ];

  const boardsOptions = boardDetails?.map((item) => {
    return {
      label: item.title,
      value: item.id
    };
  });

  return (
    <ProjectHOC title="Board">
      {isRetroLoading && (
        <div className={styles.boardMainContainer}>
          <BoardColumnsPlaceholder
            columns={3}
            dropdowns={2}
            cardHeight={55}
            dataTestId="retro-loading"
          />
        </div>
      )}
      {!isRetroLoading && (
        <div className={styles.filterRow}>
          {sprintsOptions.length > 0 && (
            <div style={{ maxWidth: '250px', width: '100%' }}>
              <Dropdown
                label="Sprint"
                dataTestId="Sprint"
                onValueChanged={onSprintChange}
                onValueBlur={() => {}}
                value={selectedSprintId}
                name="sprint"
                options={sprintsOptions}
              />
            </div>
          )}
          {hasRetro && (
            <div style={{ maxWidth: '250px', width: '100%' }}>
              <Dropdown
                label="Board"
                dataTestId="board"
                onValueChanged={onBoardChange}
                onValueBlur={() => {}}
                value={selectedBoard?.id || ''}
                name="board"
                options={boardsOptions}
              />
            </div>
          )}
          <div className={styles.showAllRetros}>
            <ShowCompletedCheckbox
              checked={showAllRetros}
              onChange={onShowAllRetrosChange}
              label="Show completed retros"
              dataTestId="show-all-retros-checkbox"
            />
          </div>
        </div>
      )}
      {!isRetroLoading && !hasRetro && (
        <p className={styles.noSprint}>
          {showAllRetros && sprintsOptions.length > 0
            ? 'Select a sprint to view its retro'
            : 'No Active Sprint'}
        </p>
      )}
      {!isRetroLoading && hasRetro && (
        <>
          <div className={styles.boardMainContainer}>
            <DragDropContext onDragEnd={dragEventHandler}>
              {selectedBoard?.statuses.map((column) => (
                <DroppableColumn
                  key={column.id}
                  name={column.description}
                  id={column.id}
                  totalTicket={ticketByStatus[column.id]?.length ?? 0}
                  projectId={projectId}
                  sprintId={selectedSprintId}
                  createBtn={
                    <CreateRetroItem
                      onItemCreate={(data) => {
                        onRetroItemCreate(data, column.id);
                      }}
                      className={styles.cardAddNewCard}
                      dataTestId={`create-retro-item-${column.id}`}
                    />
                  }
                >
                  {ticketByStatus[column.id]?.map((item, index) => (
                    <DraggableRetroItem
                      currentEditId={currentEditId}
                      setCurrentEditId={setCurrentEditId}
                      key={item.id}
                      item={item}
                      index={index}
                      onRemoveItem={onRemoveItem}
                      onUpdateItem={onUpdateItem}
                      projectId={projectId}
                      draggableId={`${item.id}`}
                    />
                  ))}
                </DroppableColumn>
              ))}
            </DragDropContext>
          </div>
        </>
      )}
    </ProjectHOC>
  );
}
