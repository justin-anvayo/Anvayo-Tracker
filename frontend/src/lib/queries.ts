import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { Project, UserMini } from "../types";

export const useProjects = () =>
  useQuery({ queryKey: ["projects"], queryFn: () => api<Project[]>("/api/projects/?is_archived=false") });

export const usePeople = () =>
  useQuery({ queryKey: ["people"], queryFn: () => api<UserMini[]>("/api/people/"), staleTime: 60_000 });

/** People an issue in this project can be assigned to: active project members who can work on issues. */
export const useAssignees = (projectId?: number | string) =>
  useQuery({
    queryKey: ["people", "assignable", String(projectId)],
    queryFn: () => api<UserMini[]>(`/api/people/?assignable_to=${projectId}`),
    enabled: !!projectId,
    staleTime: 60_000,
  });
