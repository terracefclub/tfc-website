-- Synthetic menus only (invented content), shaped like a WordPress dump. Used with wp-import-plan.synthetic.json.
CREATE TABLE `wp_posts` (
  `ID` longtext,
  `post_title` longtext,
  `post_type` longtext,
  `post_status` longtext,
  `menu_order` longtext,
  PRIMARY KEY (`x`)
) ENGINE=InnoDB;
INSERT INTO `wp_posts` VALUES
('9001','About','nav_menu_item','publish','1'),
('9002','Our history','nav_menu_item','publish','2'),
('9003','Dues &amp; fees','nav_menu_item','publish','3'),
('9004','Deep link','nav_menu_item','publish','4'),
('9005','Events','nav_menu_item','publish','5'),
('9006','More','nav_menu_item','publish','6'),
('9007','Shop','nav_menu_item','publish','7'),
('9008','Write to us','nav_menu_item','publish','8'),
('9009','Deleted page','nav_menu_item','publish','9'),
('9010','Orphan','nav_menu_item','publish','10'),
('9011','','nav_menu_item','publish','1'),
('9012','Draft story','nav_menu_item','publish','2'),
('9013','Old path','nav_menu_item','publish','3'),
('9014','Anchor','nav_menu_item','publish','1');
CREATE TABLE `wp_postmeta` (
  `post_id` longtext,
  `meta_key` longtext,
  `meta_value` longtext,
  PRIMARY KEY (`x`)
) ENGINE=InnoDB;
INSERT INTO `wp_postmeta` VALUES
('9001','_menu_item_type','post_type'),
('9001','_menu_item_menu_item_parent','0'),
('9001','_menu_item_object_id','1001'),
('9002','_menu_item_type','post_type'),
('9002','_menu_item_menu_item_parent','9001'),
('9002','_menu_item_object_id','1006'),
('9003','_menu_item_type','post_type'),
('9003','_menu_item_menu_item_parent','9002'),
('9003','_menu_item_object_id','1002'),
('9004','_menu_item_type','custom'),
('9004','_menu_item_menu_item_parent','9003'),
('9004','_menu_item_url','https://deep.example.invalid/'),
('9005','_menu_item_type','custom'),
('9005','_menu_item_menu_item_parent','0'),
('9005','_menu_item_url','https://princetonterraceclub.org/events/'),
('9006','_menu_item_type','custom'),
('9006','_menu_item_menu_item_parent','0'),
('9006','_menu_item_url','#'),
('9007','_menu_item_type','custom'),
('9007','_menu_item_menu_item_parent','9006'),
('9007','_menu_item_url','https://shop.example.invalid/store?ref=menu'),
('9008','_menu_item_type','custom'),
('9008','_menu_item_menu_item_parent','9006'),
('9008','_menu_item_url','mailto:club@example.invalid'),
('9009','_menu_item_type','post_type'),
('9009','_menu_item_menu_item_parent','0'),
('9009','_menu_item_object_id','999999'),
('9010','_menu_item_type','custom'),
('9010','_menu_item_menu_item_parent','424242'),
('9010','_menu_item_url','https://princetonterraceclub.org/membership/dues/'),
('9011','_menu_item_type','post_type'),
('9011','_menu_item_menu_item_parent','0'),
('9011','_menu_item_object_id','2004'),
('9012','_menu_item_type','post_type'),
('9012','_menu_item_menu_item_parent','0'),
('9012','_menu_item_object_id','2005'),
('9013','_menu_item_type','custom'),
('9013','_menu_item_menu_item_parent','0'),
('9013','_menu_item_url','https://princetonterraceclub.org/nothing-here/'),
('9014','_menu_item_type','custom'),
('9014','_menu_item_menu_item_parent','0'),
('9014','_menu_item_url','https://princetonterraceclub.org/about/history/#board');
CREATE TABLE `wp_terms` (
  `term_id` longtext,
  `name` longtext,
  `slug` longtext,
  PRIMARY KEY (`x`)
) ENGINE=InnoDB;
INSERT INTO `wp_terms` VALUES
('11','Main menu','main-menu'),
('12','Footer links','footer-links'),
('13','Spare','spare');
CREATE TABLE `wp_term_taxonomy` (
  `term_taxonomy_id` longtext,
  `term_id` longtext,
  `taxonomy` longtext,
  PRIMARY KEY (`x`)
) ENGINE=InnoDB;
INSERT INTO `wp_term_taxonomy` VALUES
('111','11','nav_menu'),
('112','12','nav_menu'),
('113','13','nav_menu');
CREATE TABLE `wp_term_relationships` (
  `object_id` longtext,
  `term_taxonomy_id` longtext,
  PRIMARY KEY (`x`)
) ENGINE=InnoDB;
INSERT INTO `wp_term_relationships` VALUES
('9001','111'),
('9002','111'),
('9003','111'),
('9004','111'),
('9005','111'),
('9006','111'),
('9007','111'),
('9008','111'),
('9009','111'),
('9010','111'),
('9011','112'),
('9012','112'),
('9013','112'),
('9014','113');
CREATE TABLE `wp_options` (
  `option_name` longtext,
  `option_value` longtext,
  PRIMARY KEY (`x`)
) ENGINE=InnoDB;
INSERT INTO `wp_options` VALUES
('blogname','Synthetic Terrace'),
('stylesheet','Divi'),
('theme_mods_Divi','a:2:{s:18:"nav_menu_locations";a:2:{s:12:"primary-menu";i:11;s:11:"footer-menu";i:12;}s:10:"custom_css";s:7:"ignored";}');
