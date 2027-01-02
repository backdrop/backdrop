<?php
/**
 * @file
 * Class providing forms and settings for the collapsible Layout block style.
 */

/**
 * Plugin class for collapsible Layout block style.
 */
class LayoutStyleCollapsible extends LayoutStyle {
  /**
   * Constructor for a Layout style dynamic class.
   */
  public function __construct($plugin_name, array $data = array()) {
    parent::__construct($plugin_name, $data);
    $this->settings += array(
      'open' => FALSE,
      'inner_name' => '',
      'title_classes' => 'block-title',
      'content_tag' => 'div',
      'content_classes' => '',
    );
  }

  /**
   * Specifies the settings form for configuring the style.
   */
  public function form(&$form, &$form_state) {
    parent::form($form, $form_state);

    if (!$this->is_region) {
      $form['open'] = array(
        '#type' => 'checkbox',
        '#title' => t('Open by default'),
        '#description' => t('Display the block open by default.'),
        '#weight' => -100,
        '#default_value' => $this->settings['open'],
      );
      $form['inner_name'] = array(
        '#title' => t('Name'),
        '#type' => 'textfield',
        '#default_value' => $this->settings['inner_name'],
        // Multiple details elements with the same name attribute on the same
        // page will behave so that only one can be open at a time.
        // @see https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/details
        '#description' => t('Collapsible blocks with the same name behave like an exclusive accordion, in which only one block can remain open at a time.'),
        '#weight' => -99,
      );
      $form['title_classes'] = array(
        '#title' => t('Heading classes'),
        '#type' => 'textfield',
        '#default_value' => $this->settings['title_classes'],
        '#description' => t('Additional classes to be added to the block title.'),
        '#weight' => 3,
      );
      $form['content_tag'] = array(
        '#title' => t('Content tag'),
        '#type' => 'select',
        '#options' => array(
          'div' => 'DIV',
          'aside' => 'ASIDE',
          'section' => 'SECTION',
          'nav' => 'NAV',
          'p' => 'P',
          '' => t('No wrapper'),
        ),
        '#default_value' => $this->settings['content_tag'],
        '#weight' => 8,
      );
      $form['content_classes'] = array(
        '#title' => t('Content classes'),
        '#type' => 'textfield',
        '#default_value' => $this->settings['content_classes'],
        '#description' => t('Additional classes to be added to the content within this block.'),
        '#states' => array(
          'invisible' => array('[name="style_settings[content_tag]"]' => array('value' => '')),
        ),
        '#weight' => 9,
      );
    }
  }

}
