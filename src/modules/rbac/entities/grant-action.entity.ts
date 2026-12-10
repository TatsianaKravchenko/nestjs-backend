import {
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  type Relation,
} from 'typeorm';

import { Grant } from './grant.entity';
import { PermissionAction } from './permission-action.entity';

/**
 * An explicit action of a grant. The foreign key to `permission_actions`
 * guarantees the action belongs to some permission; the application checks it
 * is one of the grant's own permission.
 */
@Entity('grant_actions')
export class GrantAction {
  @PrimaryColumn({ name: 'grant_id', type: 'uuid' })
  grantId!: string;

  @PrimaryColumn({ name: 'permission_action_id', type: 'uuid' })
  permissionActionId!: string;

  @ManyToOne(() => Grant, (grant) => grant.grantActions, {
    onDelete: 'CASCADE',
    nullable: false,
  })
  @JoinColumn({ name: 'grant_id' })
  grant!: Relation<Grant>;

  @Index()
  @ManyToOne(() => PermissionAction, {
    onDelete: 'CASCADE',
    nullable: false,
  })
  @JoinColumn({ name: 'permission_action_id' })
  permissionAction!: Relation<PermissionAction>;
}
