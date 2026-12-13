import type { Migration } from '../migrate';
import { initial } from './001_initial';
import { historyLog } from './002_history_log';
import { media } from './003_media';
import { versions } from './004_versions';
import { slateNumbers } from './005_slate_numbers';
import { departmentStatus } from './006_department_status';
import { shotSeen } from './007_shot_seen';
import { video } from './008_video';
import { sceneApprovals } from './009_scene_approvals';
import { notifications } from './010_notifications';
import { lookups } from './011_lookups';
import { characterIds } from './012_character_ids';
import { approvalsKept } from './013_approvals_kept';
import { plans } from './014_plans';
import { canvasPolish } from './015_canvas_polish';
import { scoutPhotos } from './016_scout_photos';
import { folders } from './017_folders';

/** Every migration, oldest first. A file's schema version is the number of migrations it has run. */
export const MIGRATIONS: readonly Migration[] = [initial, historyLog, media, versions, slateNumbers, departmentStatus, shotSeen, video, sceneApprovals, notifications, lookups, characterIds, approvalsKept, plans, canvasPolish, scoutPhotos, folders];

export const SCHEMA_VERSION = MIGRATIONS.length;
