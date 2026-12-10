import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
} from 'typeorm';

import { Permission } from './permission.entity';

/** One action a permission supports. An action exists once per permission. */
@Entity('permission_actions')
@Unique(['permissionId', 'action'])
export class PermissionAction {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Permission, (permission) => permission.permissionActions, {
    onDelete: 'CASCADE',
    nullable: false,
  })
  @JoinColumn({ name: 'permission_id' })
  permission!: Relation<Permission>;

  @Column({ name: 'permission_id', type: 'uuid' })
  permissionId!: string;

  /** Normalized action name, e.g. `read`. */
  @Column({ type: 'varchar', length: 64 })
  action!: string;

  /** Position in the permission's action list; keeps the API order stable. */
  @Column({ type: 'integer', default: 0 })
  position!: number;
}
